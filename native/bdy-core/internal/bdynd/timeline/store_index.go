package timeline

import (
	"context"
	"fmt"
	"os"
	"path/filepath"
	"time"
)

// Remote index publishing. The per-branch index and the project-level branch
// list are written before the branch ref: the ref is the publication point, so
// anything visible under refs/heads must already be fully described.

// BuildBranchIndex collects every local node of the branch a ref points at.
func (s *Store) BuildBranchIndex(ref, projectID string) (BranchIndex, error) {
	if ref == "" {
		return BranchIndex{}, fmt.Errorf("BuildBranchIndex: empty ref")
	}
	branch := BranchNameOfRef(ref)
	nodes, err := s.DB.NodesByBranch(branch)
	if err != nil {
		return BranchIndex{}, err
	}
	tip, err := s.DB.Ref(ref)
	if err != nil {
		return BranchIndex{}, err
	}
	merges, err := s.DB.AllMergeSources()
	if err != nil {
		return BranchIndex{}, err
	}
	blockIDs := make([]string, 0, len(nodes))
	for _, n := range nodes {
		blockIDs = append(blockIDs, "node-"+n.CommitID)
	}
	blocks, err := s.DB.BlockMetaMap(blockIDs)
	if err != nil {
		return BranchIndex{}, err
	}
	entries := make([]BranchIndexEntry, 0, len(nodes))
	for _, n := range nodes {
		entry := BranchIndexEntry{
			NodeID:       n.CommitID,
			ParentID:     n.ParentID,
			Branch:       n.Branch,
			Seq:          n.Seq,
			Message:      n.Message,
			Author:       n.Author,
			TimeMs:       n.TimestampMs,
			GitSHA:       n.GitSHA,
			GitParentSHA: n.GitParentSHA,
			ManifestOID:  n.ManifestOID,
			Kind:         n.Kind,
			MergeSources: merges[n.CommitID],
		}
		if meta, ok := blocks["node-"+n.CommitID]; ok {
			entry.BlockSHA256 = meta.SHA256
			entry.BlockSize = meta.Size
		}
		entries = append(entries, entry)
	}
	return BranchIndex{
		Schema:      IndexSchema,
		ProjectID:   projectID,
		Ref:         ref,
		Branch:      branch,
		Tip:         tip,
		UpdatedAtMs: time.Now().UnixMilli(),
		Nodes:       entries,
	}, nil
}

// PublishBranchIndex uploads a branch index through the store's current
// transfer (nil transfer writes the local copy only).
func (s *Store) PublishBranchIndex(ctx context.Context, idx BranchIndex) error {
	raw, err := MarshalBranchIndex(idx)
	if err != nil {
		return err
	}
	localPath := filepath.Join(s.Layout.TimelinesDir(), branchIndexPrefix+BranchFileName(idx.Ref)+".json")
	if err := os.MkdirAll(s.Layout.TimelinesDir(), 0o755); err != nil {
		return err
	}
	if err := os.WriteFile(localPath, append(raw, '\n'), 0o644); err != nil {
		return err
	}
	if s.Transfer == nil {
		return nil
	}
	if err := s.Transfer.UploadFile(ctx, localPath, s.Remote.TimelinePath(idx.Ref)); err != nil {
		return err
	}
	s.log(ctx, LevelInfo, "index", idx.Ref, "branch index published")
	return nil
}

// BuildBranchList lists every branch ref known locally with its tip and size.
func (s *Store) BuildBranchList(projectID string) (BranchListIndex, error) {
	refs, err := s.DB.RefsAll()
	if err != nil {
		return BranchListIndex{}, err
	}
	entries := make([]BranchListEntry, 0, len(refs))
	for _, ref := range refs {
		if ref.Name == "" || ref.Name == "HEAD" || ref.NodeID == "" {
			continue
		}
		node, err := s.DB.NodeByID(ref.NodeID)
		if err != nil {
			return BranchListIndex{}, err
		}
		if node.CommitID == "" {
			// A ref pointing at a node this index never saw is not publishable.
			continue
		}
		branch := BranchNameOfRef(ref.Name)
		nodes, err := s.DB.NodesByBranch(branch)
		if err != nil {
			return BranchListIndex{}, err
		}
		entries = append(entries, BranchListEntry{
			Ref:         ref.Name,
			Branch:      branch,
			Tip:         ref.NodeID,
			UpdatedAtMs: ref.UpdatedAtMs,
			NodeCount:   len(nodes),
		})
	}
	return BranchListIndex{
		Schema:      IndexSchema,
		ProjectID:   projectID,
		UpdatedAtMs: time.Now().UnixMilli(),
		Branches:    entries,
	}, nil
}

// PublishBranchList uploads the project-level branch tip list.
func (s *Store) PublishBranchList(ctx context.Context, idx BranchListIndex) error {
	raw, err := MarshalBranchList(idx)
	if err != nil {
		return err
	}
	localPath := filepath.Join(s.Layout.TimelinesDir(), BranchesIndexName)
	if err := os.MkdirAll(s.Layout.TimelinesDir(), 0o755); err != nil {
		return err
	}
	if err := os.WriteFile(localPath, append(raw, '\n'), 0o644); err != nil {
		return err
	}
	if s.Transfer == nil {
		return nil
	}
	if err := s.Transfer.UploadFile(ctx, localPath, s.Remote.BranchesListPath()); err != nil {
		return err
	}
	s.log(ctx, LevelInfo, "index", "branches", "branch list published")
	return nil
}

// DownloadRemoteFile fetches a small remote metadata file into memory using the
// store's current transfer.
func (s *Store) DownloadRemoteFile(ctx context.Context, remotePath string) ([]byte, error) {
	return DownloadRemoteTemp(ctx, s.Transfer, remotePath)
}

// DownloadRemoteTemp downloads one small remote file through a temp file and
// returns its bytes. It works without a Store, which the RPC layer needs for
// metadata probes that must not create timeline directories.
func DownloadRemoteTemp(ctx context.Context, xfer RemoteTransfer, remotePath string) ([]byte, error) {
	if xfer == nil {
		return nil, fmt.Errorf("DownloadRemoteTemp: no remote transfer configured")
	}
	tmp, err := os.CreateTemp("", "bdy-remote-*.download")
	if err != nil {
		return nil, err
	}
	name := tmp.Name()
	if err := tmp.Close(); err != nil {
		_ = os.Remove(name)
		return nil, err
	}
	defer os.Remove(name)
	if err := xfer.DownloadFile(ctx, remotePath, name); err != nil {
		return nil, err
	}
	return os.ReadFile(name)
}
