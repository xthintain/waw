package timeline

import (
	"context"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"time"
)

// RemoteTransfer is the narrow remote interface the timeline layer depends on.
type RemoteTransfer interface {
	UploadFile(ctx context.Context, localPath, remotePath string) error
	DownloadFile(ctx context.Context, remotePath, localPath string) error
	Exists(ctx context.Context, remotePath string) (bool, error)
	ListFiles(ctx context.Context, remoteRoot string) ([]string, error)
	DeleteFiles(ctx context.Context, remotePaths []string) error
}

// Store coordinates the local index, the local block store, and the remote
// transfer layer for one timeline project.
type Store struct {
	DB       *DB
	Layout   Layout
	Remote   RemoteLayout
	Transfer RemoteTransfer
	Cfg      Config
	Log      Logger
}

// NewStore creates a Store, opening (or creating) the local index database.
func NewStore(dbPath string, layout Layout, remote RemoteLayout, transfer RemoteTransfer, cfg Config) (*Store, error) {
	db, err := OpenDB(dbPath)
	if err != nil {
		return nil, err
	}
	if err := db.ImportLegacySyncFiles(layout); err != nil {
		db.Close()
		return nil, err
	}
	cfg = cfg.WithDefaults()
	return &Store{
		DB:       db,
		Layout:   layout,
		Remote:   remote,
		Transfer: transfer,
		Cfg:      cfg,
		Log:      NopLogger{},
	}, nil
}

func (s *Store) LoadSyncWait() (SyncWait, error) { return s.DB.LoadSyncWait() }
func (s *Store) EnqueuePending(item PendingSync, reason, message, remoteRoot string) error {
	return s.DB.EnqueuePending(item, reason, message, remoteRoot)
}
func (s *Store) RemovePending(commitID string) error { return s.DB.RemovePending(commitID) }
func (s *Store) UpdatePendingUpload(commitID, remotePath string, state UploadResume) error {
	return s.DB.UpdatePendingUpload(commitID, remotePath, state)
}
func (s *Store) DeletePendingUpload(commitID, remotePath string) error {
	return s.DB.DeletePendingUpload(commitID, remotePath)
}
func (s *Store) FilterUnsyncedObjects(oids []string) ([]string, error) {
	return s.DB.FilterUnsyncedObjects(s.Remote.Root, oids)
}
func (s *Store) MarkRemoteObjectSynced(oid string) error {
	return s.DB.MarkRemoteObjectSynced(s.Remote.Root, oid)
}
func (s *Store) MarkRemoteObjectsSynced(oids []string) error {
	return s.DB.MarkRemoteObjectsSynced(s.Remote.Root, oids)
}
func (s *Store) IsRemoteBlockSynced(blockID string) (bool, error) {
	return s.DB.IsRemoteObjectSynced(s.Remote.Root, "block:"+blockID)
}
func (s *Store) MarkRemoteBlockSynced(blockID string) error {
	return s.DB.MarkRemoteObjectSynced(s.Remote.Root, "block:"+blockID)
}
func (s *Store) AppendSyncAudit(event SyncAuditEvent) error { return s.DB.AppendSyncAudit(event) }
func (s *Store) ReadSyncAudit(commitID string) ([]SyncAuditEvent, error) {
	return s.DB.ReadSyncAudit(commitID)
}

func (s *Store) Close() error {
	return s.DB.Close()
}

// Init creates all local timeline directories.
func (s *Store) Init() error {
	for _, dir := range s.Layout.Dirs() {
		if err := os.MkdirAll(dir, 0o755); err != nil {
			return err
		}
	}
	return nil
}

// AppendNode records a commit node into the local pending index.
func (s *Store) AppendNode(ctx context.Context, n NodeMeta) error {
	blockID := "node-" + n.CommitID
	if err := s.DB.RecordNode(n, blockID); err != nil {
		return err
	}
	meta := NewBlockMeta(blockID, KindNode)
	meta.State = StatePending
	meta.CreatedAt = time.UnixMilli(int64(n.TimestampMs))
	return s.DB.RecordBlock(meta)
}

// FlushNode writes a single node as a standalone NodeBlock file in the local
// pending directory.
func (s *Store) FlushNode(ctx context.Context, n NodeMeta, ops []DeltaOp, refs []ObjectRef) (string, error) {
	h := NodeBlockHeader{
		NodeID:       n.CommitID,
		ParentNodeID: n.ParentID,
		ProjectID:    n.Branch,
		Author:       n.Author,
		TimestampMs:  n.TimestampMs,
		Seq:          n.Seq,
	}
	if anchor, ok := gitAnchorOp(n); ok {
		ops = append([]DeltaOp{anchor}, ops...)
	}
	// The header has no room for message/kind; without them a node block on the
	// netdisk cannot be turned back into a timeline row on another machine.
	if metaOp, ok := nodeMetaOp(n); ok {
		ops = append([]DeltaOp{metaOp}, ops...)
	}
	encoded, err := encodeNodeBlockForTest(h, ops, refs)
	if err != nil {
		return "", err
	}
	blockID := "node-" + n.CommitID
	if err := ValidateBlockID(blockID); err != nil {
		return "", err
	}
	localPath := s.pendingBlockPath(blockID)
	if err := os.MkdirAll(s.Layout.PendingDir(), 0o755); err != nil {
		return "", err
	}
	if err := writeObjectFileAtomic(s.Layout, localPath, encoded, 0o644); err != nil {
		return "", err
	}
	meta := NewBlockMeta(blockID, KindNode)
	meta.State = StateActive
	meta.Size = int64(len(encoded))
	meta.SHA256 = HashBytes(encoded)
	meta.RemotePath = s.Remote.ArchivesDir() + "/" + remoteFileName(blockID) + ".block"
	meta.CreatedAt = time.UnixMilli(int64(n.TimestampMs))
	if err := s.DB.RecordBlock(meta); err != nil {
		return "", err
	}
	s.log(ctx, LevelInfo, "flush", blockID, "node flushed")
	return blockID, nil
}

// BuildSegment merges nodes into a SegmentBlock, writes it locally, and
// uploads it to the remote archive area.
func (s *Store) BuildSegment(ctx context.Context, project string, nodes []NodeMeta, blocks [][]byte) (string, error) {
	if len(nodes) == 0 || len(nodes) != len(blocks) {
		return "", fmt.Errorf("BuildSegment: node/block count mismatch")
	}
	from := nodes[0].Seq
	to := nodes[len(nodes)-1].Seq
	segID := BlockID(KindSegment, project, from, to)
	if segID == "" {
		return "", fmt.Errorf("BuildSegment: bad segment id")
	}
	sh := SegmentHeader{
		SegmentID:   segID,
		ProjectID:   project,
		BeginSeq:    from,
		EndSeq:      to,
		NodeCount:   uint64(len(nodes)),
		Compression: 1,
	}
	compressed := make([][]byte, 0, len(blocks))
	for _, b := range blocks {
		cb, _, err := compressIfNeeded(b, 1)
		if err != nil {
			return "", err
		}
		compressed = append(compressed, cb)
	}
	encoded, err := encodeSegmentBlock(sh, compressed)
	if err != nil {
		return "", err
	}
	localPath := filepath.Join(s.Layout.ArchivesDir(), LocalFileName(segID)+".pack.zst")
	if err := os.MkdirAll(s.Layout.ArchivesDir(), 0o755); err != nil {
		return "", err
	}
	if err := writeObjectFileAtomic(s.Layout, localPath, encoded, 0o644); err != nil {
		return "", err
	}
	meta := NewBlockMeta(segID, KindSegment)
	meta.State = StateSealed
	meta.Size = int64(len(encoded))
	meta.SHA256 = HashBytes(encoded)
	meta.RemotePath = s.Remote.ArchivePackPath(segID)
	if err := s.DB.RecordBlock(meta); err != nil {
		return "", err
	}
	for _, n := range nodes {
		// Keep node.block_id pointing at the node's own flushed block so node
		// restore can locate it directly. Segment membership is implied by the
		// segment block's index, not by overwriting node location.
		if err := s.DB.RecordNode(n, "node-"+n.CommitID); err != nil {
			return "", err
		}
	}
	s.log(ctx, LevelInfo, "repack", segID, "segment built")
	return segID, nil
}

// UploadBlock uploads a locally built block to its recorded remote path.
func (s *Store) UploadBlock(ctx context.Context, id string) error {
	if err := ValidateBlockID(id); err != nil {
		return err
	}
	state, err := s.DB.BlockState(id)
	if err != nil {
		return err
	}
	if state == "" {
		return fmt.Errorf("UploadBlock: unknown block %s", id)
	}
	localPath := s.findLocalBlock(id)
	if localPath == "" {
		return fmt.Errorf("UploadBlock: local file for %s not found", id)
	}
	data, err := s.readLocalBlock(localPath)
	if err != nil {
		return err
	}
	expected, err := s.blockSHA(id)
	if err != nil {
		return fmt.Errorf("UploadBlock: missing recorded hash for %s: %w", id, err)
	}
	if expected == "" {
		return fmt.Errorf("UploadBlock: missing recorded hash for %s", id)
	}
	if HashBytes(data) != expected {
		return fmt.Errorf("UploadBlock: %s local hash mismatch before upload", id)
	}
	remotePath := s.remotePathFor(id, state)
	if remotePath == "" {
		return fmt.Errorf("UploadBlock: no remote path for %s", id)
	}
	if s.Transfer == nil {
		return fmt.Errorf("UploadBlock: no remote transfer configured")
	}
	synced, _ := s.IsRemoteBlockSynced(id)
	if !synced {
		// Upload directly with overwrite semantics (rtype=3 on Baidu) instead of
		// listing the entire remote archives/ directory before every block upload.
		if err := s.Transfer.UploadFile(ctx, localPath, remotePath); err != nil {
			return err
		}
		_ = s.MarkRemoteBlockSynced(id)
	}
	if err := s.DB.SetBlockState(id, StateActive); err != nil {
		return err
	}
	s.log(ctx, LevelInfo, "upload", id, "uploaded "+remotePath)
	return nil
}

// DownloadBlock downloads a block from the remote to a local path and verifies
// its SHA-256 against the recorded hash. On mismatch the temporary file is
// removed and an error is returned (caller may retry).
func (s *Store) DownloadBlock(ctx context.Context, id string) (string, error) {
	if err := ValidateBlockID(id); err != nil {
		return "", err
	}
	state, err := s.DB.BlockState(id)
	if err != nil {
		return "", err
	}
	if state == "" {
		return "", fmt.Errorf("DownloadBlock: unknown block %s", id)
	}
	expected, err := s.blockSHA(id)
	if err != nil || expected == "" {
		return "", fmt.Errorf("DownloadBlock: missing recorded hash for %s", id)
	}
	if s.Transfer == nil {
		return "", fmt.Errorf("DownloadBlock: no remote transfer configured")
	}
	remotePath := s.remotePathFor(id, state)
	if remotePath == "" {
		return "", fmt.Errorf("DownloadBlock: no remote path for %s", id)
	}
	localPath := filepath.Join(s.Layout.CacheDir(), LocalFileName(id)+".pack")
	if err := os.MkdirAll(s.Layout.CacheDir(), 0o755); err != nil {
		return "", err
	}
	if err := ensureNoSymlinkComponents(s.Layout.Root, localPath); err != nil {
		return "", err
	}
	tmp, err := s.randomDownloadPath(s.Layout.CacheDir())
	if err != nil {
		return "", err
	}
	defer os.Remove(tmp)
	if err := s.Transfer.DownloadFile(ctx, remotePath, tmp); err != nil {
		return "", err
	}
	data, err := s.readLocalBlock(tmp)
	if err != nil {
		return "", err
	}
	if HashBytes(data) != expected {
		return "", fmt.Errorf("DownloadBlock: %s hash mismatch; corrupt file removed", id)
	}
	if info, err := os.Lstat(localPath); err == nil {
		if info.Mode()&os.ModeSymlink != 0 || !info.Mode().IsRegular() {
			return "", fmt.Errorf("refusing to overwrite non-regular block %q", localPath)
		}
	} else if !os.IsNotExist(err) {
		return "", err
	}
	if err := os.Rename(tmp, localPath); err != nil {
		return "", err
	}
	return localPath, nil
}

func (s *Store) randomDownloadPath(dir string) (string, error) {
	f, err := os.CreateTemp(dir, ".bdy-download-*")
	if err != nil {
		return "", err
	}
	name := f.Name()
	if err := f.Close(); err != nil {
		_ = os.Remove(name)
		return "", err
	}
	_ = os.Remove(name)
	return name, nil
}

// pendingBlockPath is the encoded local name of one pending node block. The
// block id itself (`node-sha256:<hex>`) keeps its colons; only the file name
// is encoded for Windows.
func (s *Store) pendingBlockPath(id string) string {
	return filepath.Join(s.Layout.PendingDir(), LocalFileName(id)+".block")
}

// safeLocalBlockPath reports whether path is a regular non-symlink file
// inside the timeline root (no symlinked parent components either).
func (s *Store) safeLocalBlockPath(path string) bool {
	if path == "" {
		return false
	}
	if err := ensureNoSymlinkComponents(s.Layout.Root, path); err != nil {
		return false
	}
	info, err := os.Lstat(path)
	if err != nil {
		return false
	}
	return info.Mode().IsRegular() && info.Mode()&os.ModeSymlink == 0
}

// readLocalBlock reads a local block without following symlinks.
func (s *Store) readLocalBlock(path string) ([]byte, error) {
	if err := ensureNoSymlinkComponents(s.Layout.Root, path); err != nil {
		return nil, err
	}
	info, err := os.Lstat(path)
	if err != nil {
		return nil, err
	}
	if info.Mode()&os.ModeSymlink != 0 {
		return nil, fmt.Errorf("refusing to read symbolic link block %q", path)
	}
	if !info.Mode().IsRegular() {
		return nil, fmt.Errorf("refusing to read non-regular block %q", path)
	}
	return os.ReadFile(path)
}

// findLocalBlock returns the existing local file for a block, preferring the
// encoded name. Blocks written by an older POSIX build live under the raw id
// (`node-sha256:<hex>.block`); such a legacy file is only accepted when it is
// a regular non-symlink inside the slot directory AND its bytes match the
// recorded SHA-256, then best-effort renamed to the encoded name.
func (s *Store) findLocalBlock(id string) string {
	if err := ValidateBlockID(id); err != nil {
		return ""
	}
	slots := []struct {
		dir    string
		suffix string
	}{
		{s.Layout.ArchivesDir(), ".pack.zst"},
		{s.Layout.CheckpointsDir(), ".pack.zst"},
		{s.Layout.PendingDir(), ".block"},
		{s.Layout.CacheDir(), ".pack"},
	}
	encoded := LocalFileName(id)
	storedSHA, shaErr := s.blockSHA(id)
	for _, slot := range slots {
		path := filepath.Join(slot.dir, encoded+slot.suffix)
		if s.safeLocalBlockPath(path) {
			return path
		}
		if id == encoded {
			continue
		}
		legacy := filepath.Join(slot.dir, id+slot.suffix)
		if filepath.Dir(legacy) != filepath.Clean(slot.dir) {
			continue
		}
		if !s.safeLocalBlockPath(legacy) {
			continue
		}
		if shaErr != nil || storedSHA == "" {
			continue
		}
		data, err := s.readLocalBlock(legacy)
		if err != nil || HashBytes(data) != storedSHA {
			continue
		}
		if err := ensureNoSymlinkComponents(s.Layout.Root, path); err != nil {
			continue
		}
		if info, err := os.Lstat(path); err == nil {
			if info.Mode()&os.ModeSymlink != 0 || !info.Mode().IsRegular() {
				continue
			}
			// Encoded target exists but was not accepted above (e.g. it is not
			// regular); never overwrite it.
			continue
		} else if !os.IsNotExist(err) {
			continue
		}
		if err := os.Rename(legacy, path); err != nil {
			// Rename can fail while the legacy file is open elsewhere; the
			// caller can still use the verified legacy path.
			return legacy
		}
		return path
	}
	return ""
}

func (s *Store) blockSHA(id string) (string, error) {
	var sha string
	err := s.DB.sql.QueryRow(`SELECT sha256 FROM blocks WHERE id=?`, id).Scan(&sha)
	if err != nil {
		return "", err
	}
	return sha, nil
}

// remoteFileName keeps local IDs immutable while encoding path separators and
// provider-hostile punctuation out of remote object names. In particular,
// bdynd node IDs contain sha256:<hash>, while Baidu precreate rejects colons.
func remoteFileName(id string) string {
	return strings.NewReplacer("..", "__", ":", "_", "/", "_", "\\", "_").Replace(id)
}

func (s *Store) remotePathFor(id string, state BlockState) string {
	if err := ValidateBlockID(id); err != nil {
		return ""
	}
	switch {
	case strings.HasPrefix(id, "archive-"):
		return s.Remote.ArchivePackPath(id)
	case strings.HasPrefix(id, "segment-"):
		return s.Remote.ArchivePackPath(id)
	case strings.HasPrefix(id, "checkpoint-"):
		return s.Remote.CheckpointPackPath(id)
	case strings.HasPrefix(id, "node-"):
		return s.Remote.ArchivesDir() + "/" + remoteFileName(id) + ".block"
	}
	return ""
}

// ImportNodeBlock makes one remote node block available locally: it downloads
// into the pending directory (verifying the index's SHA-256 when given), then
// records it as an active block. An already-known block is read from disk.
func (s *Store) ImportNodeBlock(ctx context.Context, nodeID, remotePath, expectedSHA string) ([]byte, error) {
	blockID := "node-" + nodeID
	if err := ValidateBlockID(blockID); err != nil {
		return nil, err
	}
	if local := s.findLocalBlock(blockID); local != "" {
		return s.readLocalBlock(local)
	}
	if s.Transfer == nil {
		return nil, fmt.Errorf("ImportNodeBlock: no remote transfer configured")
	}
	if err := os.MkdirAll(s.Layout.PendingDir(), 0o755); err != nil {
		return nil, err
	}
	tmp, err := s.randomDownloadPath(s.Layout.PendingDir())
	if err != nil {
		return nil, err
	}
	defer os.Remove(tmp)
	if err := s.Transfer.DownloadFile(ctx, remotePath, tmp); err != nil {
		return nil, err
	}
	data, err := s.readLocalBlock(tmp)
	if err != nil {
		return nil, err
	}
	sum := HashBytes(data)
	if expectedSHA != "" && expectedSHA != sum {
		return nil, fmt.Errorf("ImportNodeBlock: %s checksum mismatch", nodeID)
	}
	final := s.pendingBlockPath(blockID)
	if err := ensureNoSymlinkComponents(s.Layout.Root, final); err != nil {
		return nil, err
	}
	if info, err := os.Lstat(final); err == nil {
		if info.Mode()&os.ModeSymlink != 0 || !info.Mode().IsRegular() {
			return nil, fmt.Errorf("ImportNodeBlock: refusing to overwrite non-regular block %q", final)
		}
	} else if !os.IsNotExist(err) {
		return nil, err
	}
	if err := os.Rename(tmp, final); err != nil {
		return nil, err
	}
	meta := NewBlockMeta(blockID, KindNode)
	meta.State = StateActive
	meta.Size = int64(len(data))
	meta.SHA256 = sum
	meta.RemotePath = remotePath
	if err := s.DB.RecordBlock(meta); err != nil {
		return nil, err
	}
	_ = s.MarkRemoteBlockSynced(blockID)
	return data, nil
}

// UpdateRef points the remote branch ref file at a node, uploading it last.
// The ref name is encoded into one flat file name so refs like "git/main" no
// longer need a subdirectory that nothing creates.
func (s *Store) UpdateRef(ctx context.Context, branch, nodeID string) error {
	now := time.Now().UnixMilli()
	if err := s.DB.UpdateRef(branch, nodeID, now); err != nil {
		return err
	}
	if s.Transfer == nil {
		return nil
	}
	refJSON, err := MarshalRefFile(RefFile{Ref: branch, NodeID: nodeID, UpdatedAtMs: now})
	if err != nil {
		return err
	}
	localPath := filepath.Join(s.Layout.RefsDir(), BranchFileName(branch)+".json")
	if err := os.MkdirAll(s.Layout.RefsDir(), 0o755); err != nil {
		return err
	}
	if err := writeObjectFileAtomic(s.Layout, localPath, append(refJSON, '\n'), 0o644); err != nil {
		return err
	}
	remotePath := s.Remote.RefPath(branch)
	if err := s.Transfer.UploadFile(ctx, localPath, remotePath); err != nil {
		return err
	}
	s.log(ctx, LevelInfo, "ref", branch, "ref updated")
	return nil
}

// ListNodesByBranch returns the nodes of a branch ordered by seq.
func (s *Store) ListNodesByBranch(branch string) ([]NodeMeta, error) {
	return s.DB.NodesByBranch(branch)
}

// LastNodeSeq returns the highest node seq recorded locally for a branch.
func (s *Store) LastNodeSeq(branch string) (uint64, error) {
	return s.DB.LastNodeSeq(branch)
}

// ListAllNodes returns every timeline node (all branches).
func (s *Store) ListAllNodes() ([]NodeMeta, error) {
	return s.DB.NodesAll()
}

// WriteConversationBlob stores the opaque conversation JSON as a normal
// content-addressed object and indexes it on the node block.
func (s *Store) WriteConversationBlob(payload []byte, blockID string) (ObjectRef, error) {
	return s.WriteContentObject(payload, blockID)
}

// LoadConversationJSON reads the conversation object bound to a node, if any.
func (s *Store) LoadConversationJSON(nodeID string) ([]byte, error) {
	blockID, err := s.DB.NodeBlockID(nodeID)
	if err != nil || blockID == "" {
		return nil, err
	}
	blockPath := s.findLocalBlock(blockID)
	if blockPath == "" {
		return nil, nil
	}
	data, err := s.readLocalBlock(blockPath)
	if err != nil {
		return nil, nil
	}
	_, ops, _, err := decodeNodeBlock(data)
	if err != nil {
		return nil, err
	}
	oid := ConversationOIDFromOps(ops)
	if oid == "" {
		return nil, nil
	}
	payload, err := s.ReadContentObject(oid)
	if os.IsNotExist(err) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	return payload, nil
}

func (s *Store) log(ctx context.Context, level LogLevel, op, blockID, msg string) {
	if s.Log != nil {
		s.Log.Log(ctx, LogEvent{Level: level, Op: op, BlockID: blockID, Message: msg})
	}
}
