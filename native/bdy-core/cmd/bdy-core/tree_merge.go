package main

// Node content inspection and three-way merge over snapshot manifests.
//
// A timeline node is one complete filtered working-tree state (manifest), so a
// merge is: nearest common ancestor = base, target = ours, other node = theirs.
// Text conflicts go through `git merge-file`; nothing here writes to the
// working tree until merge.apply has a conflict-free result.

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"os"
	"os/exec"
	"path/filepath"
	"sort"
	"strings"
	"time"

	"baiduyunStorage/internal/bdynd"
	"baiduyunStorage/internal/bdynd/timeline"
)

const mergeFileContentLimit = 8 << 20

type manifestParams struct {
	Root     string `json:"root"`
	CommitID string `json:"commitId"`
}

type manifestFileInfo struct {
	Path   string `json:"path"`
	OID    string `json:"oid"`
	SHA256 string `json:"sha256"`
	Size   int64  `json:"size"`
	Mode   uint32 `json:"mode,omitempty"`
}

type manifestResult struct {
	CommitID    string             `json:"commitId"`
	Message     string             `json:"message,omitempty"`
	ManifestOID string             `json:"manifestOid"`
	Files       []manifestFileInfo `json:"files"`
	TotalBytes  int64              `json:"totalBytes"`
}

type fileParams struct {
	Root     string `json:"root"`
	CommitID string `json:"commitId"`
	Path     string `json:"path"`
	MaxBytes int64  `json:"maxBytes,omitempty"`
}

type fileResult struct {
	CommitID  string `json:"commitId"`
	Path      string `json:"path"`
	OID       string `json:"oid"`
	Size      int64  `json:"size"`
	Binary    bool   `json:"binary,omitempty"`
	Truncated bool   `json:"truncated,omitempty"`
	Text      string `json:"text,omitempty"`
}

type diffParams struct {
	Root string `json:"root"`
	From string `json:"from"`
	To   string `json:"to"`
}

type diffFileInfo struct {
	Path      string `json:"path"`
	Status    string `json:"status"` // added | modified | deleted
	Additions int    `json:"additions,omitempty"`
	Deletions int    `json:"deletions,omitempty"`
	FromOID   string `json:"fromOid,omitempty"`
	ToOID     string `json:"toOid,omitempty"`
}

type diffResult struct {
	From      string         `json:"from"`
	To        string         `json:"to"`
	Files     []diffFileInfo `json:"files"`
	Additions int            `json:"additions"`
	Deletions int            `json:"deletions"`
	Added     int            `json:"added"`
	Modified  int            `json:"modified"`
	Deleted   int            `json:"deleted"`
}

type mergePlanParams struct {
	Root   string `json:"root"`
	Ours   string `json:"ours"`
	Theirs string `json:"theirs"`
}

type mergeFileInfo struct {
	Path      string `json:"path"`
	Status    string `json:"status"` // added | modified | deleted | conflict
	Ours      string `json:"ours,omitempty"`
	Theirs    string `json:"theirs,omitempty"`
	Conflict  string `json:"conflict,omitempty"` // content | binary | delete_modify
	Additions int    `json:"additions,omitempty"`
	Deletions int    `json:"deletions,omitempty"`
}

type mergePlanResult struct {
	Ours      string          `json:"ours"`
	Theirs    string          `json:"theirs"`
	BaseID    string          `json:"baseId,omitempty"`
	Relation  string          `json:"relation"` // same | fast_forward | contained | diverged | unrelated
	Files     []mergeFileInfo `json:"files"`
	Conflicts int             `json:"conflicts"`
	Additions int             `json:"additions"`
	Deletions int             `json:"deletions"`
}

type mergeApplyParams struct {
	Root           string          `json:"root"`
	Ours           string          `json:"ours"`
	Theirs         string          `json:"theirs"`
	Message        string          `json:"message,omitempty"`
	ConflictPolicy string          `json:"conflictPolicy,omitempty"` // abort (default) | markers
	Conversation   json.RawMessage `json:"conversation,omitempty"`
}

type mergeApplyResult struct {
	Applied       bool       `json:"applied"`
	CommitID      string     `json:"commitId,omitempty"`
	ParentID      string     `json:"parentId,omitempty"`
	Branch        string     `json:"branch,omitempty"`
	Seq           uint64     `json:"seq,omitempty"`
	Message       string     `json:"message,omitempty"`
	Relation      string     `json:"relation"`
	Conflicts     int        `json:"conflicts"`
	ConflictPaths []string   `json:"conflictPaths,omitempty"`
	FilesChanged  int        `json:"filesChanged"`
	Markers       bool       `json:"markers,omitempty"`
	Sync          syncReport `json:"sync"`
}

// mergedFile is the resolved state of one path. Entry is nil for a deletion.
type mergedFile struct {
	Path         string
	Status       string
	Entry        *bdynd.SnapshotFileEntry
	Data         []byte
	Conflict     string
	OursStatus   string
	TheirsStatus string
	Additions    int
	Deletions    int
}

func loadNodeManifest(ctx context.Context, r bdynd.Repo, store *timeline.Store, commitID string) (timeline.NodeMeta, bdynd.SnapshotManifest, error) {
	node, err := store.DB.NodeByID(commitID)
	if err != nil {
		return timeline.NodeMeta{}, bdynd.SnapshotManifest{}, err
	}
	if node.CommitID == "" {
		return timeline.NodeMeta{}, bdynd.SnapshotManifest{}, fmt.Errorf("时间线节点 %q 不存在", commitID)
	}
	if node.ManifestOID == "" {
		// A Git pointer node has no file manifest until someone asks for its
		// content. Materialize it once so diff/merge can treat every node the
		// same way, including a common ancestor that came from Git history.
		if node.GitSHA == "" {
			return node, bdynd.SnapshotManifest{}, fmt.Errorf("节点 %q 没有快照内容，无法读取或合并", commitID)
		}
		ref, refs, err := bdynd.CaptureGitCommitManifest(ctx, r, store, node.GitSHA)
		if err != nil {
			return node, bdynd.SnapshotManifest{}, fmt.Errorf("生成节点 %q 的文件清单: %w", commitID, err)
		}
		node.ManifestOID = ref.ObjectID
		if err := store.AppendNode(ctx, node); err != nil {
			return node, bdynd.SnapshotManifest{}, err
		}
		blockID := "node-" + node.CommitID
		if err := store.DB.RecordObjectsBatch(refs, blockID); err != nil {
			return node, bdynd.SnapshotManifest{}, err
		}
		if _, err := store.FlushNode(ctx, node, nil, refs); err != nil {
			return node, bdynd.SnapshotManifest{}, err
		}
	}
	manifest, err := bdynd.ReadSnapshotManifest(store, node.ManifestOID)
	if err != nil {
		return node, bdynd.SnapshotManifest{}, fmt.Errorf("读取节点 %q 的文件清单: %w", commitID, err)
	}
	return node, manifest, nil
}

func manifestIndex(m bdynd.SnapshotManifest) map[string]bdynd.SnapshotFileEntry {
	out := make(map[string]bdynd.SnapshotFileEntry, len(m.Files))
	for _, entry := range m.Files {
		out[entry.Path] = entry
	}
	return out
}

func (c *core) treeManifest(p manifestParams) (manifestResult, error) {
	r, err := c.ensureRepo(p.Root)
	if err != nil {
		return manifestResult{}, err
	}
	store, err := c.localStore(*r)
	if err != nil {
		return manifestResult{}, err
	}
	node, manifest, err := loadNodeManifest(context.Background(), *r, store, p.CommitID)
	if err != nil {
		return manifestResult{}, err
	}
	files := make([]manifestFileInfo, 0, len(manifest.Files))
	var total int64
	for _, entry := range manifest.Files {
		files = append(files, manifestFileInfo{Path: entry.Path, OID: entry.OID, SHA256: entry.SHA256, Size: entry.Size, Mode: entry.Mode})
		total += entry.Size
	}
	return manifestResult{CommitID: node.CommitID, Message: node.Message, ManifestOID: node.ManifestOID, Files: files, TotalBytes: total}, nil
}

func (c *core) treeFile(ctx context.Context, p fileParams) (fileResult, error) {
	r, err := c.ensureRepo(p.Root)
	if err != nil {
		return fileResult{}, err
	}
	store, err := c.localStore(*r)
	if err != nil {
		return fileResult{}, err
	}
	if err := c.consumeGitEvents(ctx, *r, store); err != nil {
		return fileResult{}, err
	}
	node, manifest, err := loadNodeManifest(ctx, *r, store, p.CommitID)
	if err != nil {
		return fileResult{}, err
	}
	entry, ok := manifestIndex(manifest)[filepath.ToSlash(filepath.Clean(p.Path))]
	if !ok {
		return fileResult{}, fmt.Errorf("节点 %q 中没有文件 %q", p.CommitID, p.Path)
	}
	data, err := store.EnsureContentObject(ctx, entry.OID)
	if err != nil {
		return fileResult{}, err
	}
	limit := p.MaxBytes
	if limit <= 0 || limit > mergeFileContentLimit {
		limit = 256 << 10
	}
	out := fileResult{CommitID: node.CommitID, Path: entry.Path, OID: entry.OID, Size: entry.Size}
	out.Binary = isBinary(data)
	if !out.Binary {
		if int64(len(data)) > limit {
			data = data[:limit]
			out.Truncated = true
		}
		out.Text = string(data)
	}
	return out, nil
}

func (c *core) treeDiff(ctx context.Context, p diffParams) (diffResult, error) {
	r, err := c.ensureRepo(p.Root)
	if err != nil {
		return diffResult{}, err
	}
	store, err := c.localStore(*r)
	if err != nil {
		return diffResult{}, err
	}
	return diffNodeManifests(ctx, *r, store, p.From, p.To)
}

func diffNodeManifests(ctx context.Context, r bdynd.Repo, store *timeline.Store, fromID, toID string) (diffResult, error) {
	_, fromManifest, err := loadNodeManifest(ctx, r, store, fromID)
	if err != nil {
		return diffResult{}, err
	}
	_, toManifest, err := loadNodeManifest(ctx, r, store, toID)
	if err != nil {
		return diffResult{}, err
	}
	from := manifestIndex(fromManifest)
	to := manifestIndex(toManifest)
	paths := unionPaths(from, to)
	out := diffResult{From: fromID, To: toID, Files: make([]diffFileInfo, 0, len(paths))}
	for _, path := range paths {
		before, hadBefore := from[path]
		after, hasAfter := to[path]
		if hadBefore && hasAfter && before.OID == after.OID {
			continue
		}
		info := diffFileInfo{Path: path}
		switch {
		case !hadBefore:
			info.Status = "added"
			out.Added++
		case !hasAfter:
			info.Status = "deleted"
			out.Deleted++
		default:
			info.Status = "modified"
			out.Modified++
		}
		info.FromOID, info.ToOID = before.OID, after.OID
		beforeData, err := readObjectOrEmpty(ctx, store, before.OID)
		if err != nil {
			return diffResult{}, err
		}
		afterData, err := readObjectOrEmpty(ctx, store, after.OID)
		if err != nil {
			return diffResult{}, err
		}
		info.Additions, info.Deletions = lineStats(beforeData, afterData)
		out.Additions += info.Additions
		out.Deletions += info.Deletions
		out.Files = append(out.Files, info)
	}
	return out, nil
}

// ---- merge planning ----

func (c *core) mergePlan(ctx context.Context, p mergePlanParams) (mergePlanResult, error) {
	r, err := c.ensureRepo(p.Root)
	if err != nil {
		return mergePlanResult{}, err
	}
	store, err := c.localStore(*r)
	if err != nil {
		return mergePlanResult{}, err
	}
	plan, _, _, _, err := buildMergePlan(ctx, *r, store, p.Ours, p.Theirs)
	return plan, err
}

// buildMergePlan resolves every path and returns everything merge.apply needs.
func buildMergePlan(ctx context.Context, r bdynd.Repo, store *timeline.Store, oursID, theirsID string) (mergePlanResult, timeline.NodeMeta, timeline.NodeMeta, []mergedFile, error) {
	oursNode, oursManifest, err := loadNodeManifest(ctx, r, store, oursID)
	if err != nil {
		return mergePlanResult{}, timeline.NodeMeta{}, timeline.NodeMeta{}, nil, err
	}
	theirsNode, theirsManifest, err := loadNodeManifest(ctx, r, store, theirsID)
	if err != nil {
		return mergePlanResult{}, timeline.NodeMeta{}, timeline.NodeMeta{}, nil, err
	}
	relations, err := loadLineage(store)
	if err != nil {
		return mergePlanResult{}, timeline.NodeMeta{}, timeline.NodeMeta{}, nil, err
	}
	relation, baseID := relations.classify(oursID, theirsID)
	base := bdynd.SnapshotManifest{Version: 1}
	if baseID != "" {
		_, baseManifest, err := loadNodeManifest(ctx, r, store, baseID)
		if err != nil {
			return mergePlanResult{}, timeline.NodeMeta{}, timeline.NodeMeta{}, nil, fmt.Errorf("读取共同祖先 %s: %w", baseID, err)
		}
		base = baseManifest
	}
	files, err := mergeManifests(ctx, store, base, oursManifest, theirsManifest)
	if err != nil {
		return mergePlanResult{}, timeline.NodeMeta{}, timeline.NodeMeta{}, nil, err
	}
	plan := mergePlanResult{
		Ours: oursID, Theirs: theirsID, BaseID: baseID, Relation: relation,
		Files: make([]mergeFileInfo, 0, len(files)),
	}
	for _, file := range files {
		info := mergeFileInfo{
			Path: file.Path, Status: file.Status, Conflict: file.Conflict,
			Additions: file.Additions, Deletions: file.Deletions,
			Ours: file.OursStatus, Theirs: file.TheirsStatus,
		}
		if file.Conflict != "" {
			plan.Conflicts++
		}
		plan.Additions += file.Additions
		plan.Deletions += file.Deletions
		plan.Files = append(plan.Files, info)
	}
	return plan, oursNode, theirsNode, files, nil
}

func mergeManifests(ctx context.Context, store *timeline.Store, base, ours, theirs bdynd.SnapshotManifest) ([]mergedFile, error) {
	baseIdx, oursIdx, theirsIdx := manifestIndex(base), manifestIndex(ours), manifestIndex(theirs)
	paths := unionPaths(baseIdx, oursIdx, theirsIdx)
	out := make([]mergedFile, 0, len(paths))
	for _, path := range paths {
		b, hasB := baseIdx[path]
		o, hasO := oursIdx[path]
		t, hasT := theirsIdx[path]
		file := mergedFile{
			Path:         path,
			OursStatus:   sideStatus(b, hasB, o, hasO),
			TheirsStatus: sideStatus(b, hasB, t, hasT),
		}
		switch {
		case oidOf(hasO, o) == oidOf(hasT, t):
			applyResolved(&file, o, hasO)
		case oidOf(hasO, o) == oidOf(hasB, b):
			applyResolved(&file, t, hasT)
		case oidOf(hasT, t) == oidOf(hasB, b):
			applyResolved(&file, o, hasO)
		case !hasO || !hasT:
			file.Status = "conflict"
			file.Conflict = "delete_modify"
		default:
			bData, err := readObjectOrEmpty(ctx, store, b.OID)
			if err != nil {
				return nil, err
			}
			oData, err := readObjectOrEmpty(ctx, store, o.OID)
			if err != nil {
				return nil, err
			}
			tData, err := readObjectOrEmpty(ctx, store, t.OID)
			if err != nil {
				return nil, err
			}
			if isBinary(oData) || isBinary(tData) || isBinary(bData) {
				file.Status = "conflict"
				file.Conflict = "binary"
				break
			}
			merged, conflicts, err := mergeText(oData, bData, tData)
			if err != nil {
				return nil, fmt.Errorf("合并 %s: %w", path, err)
			}
			mode := o.Mode
			if mode == 0 {
				mode = t.Mode
			}
			entry, err := writeManifestEntry(store, path, merged, mode)
			if err != nil {
				return nil, err
			}
			file.Entry = &entry
			file.Data = merged
			file.Additions, file.Deletions = lineStats(oData, merged)
			if conflicts > 0 {
				file.Status = "conflict"
				file.Conflict = "content"
			} else {
				file.Status = "modified"
			}
		}
		// Only paths whose merged state differs from ours are part of the
		// result; everything else is already what the target node holds.
		if file.Conflict == "" && oidOf(hasO, o) == entryOID(file.Entry) {
			continue
		}
		if file.Conflict == "" && file.Entry == nil && !hasO {
			continue
		}
		if file.Conflict == "" && file.Entry != nil {
			if file.Data == nil {
				data, err := readObjectOrEmpty(ctx, store, file.Entry.OID)
				if err != nil {
					return nil, err
				}
				file.Data = data
			}
			if file.Status == "" || file.Status == "modified" {
				if hasO {
					oData, err := readObjectOrEmpty(ctx, store, o.OID)
					if err != nil {
						return nil, err
					}
					file.Additions, file.Deletions = lineStats(oData, file.Data)
				} else {
					file.Status = "added"
					file.Additions, file.Deletions = lineStats(nil, file.Data)
				}
			}
		}
		out = append(out, file)
	}
	return out, nil
}

// applyResolved copies a chosen side into the merge result. Absent means the
// path is deleted by that side.
func applyResolved(file *mergedFile, entry bdynd.SnapshotFileEntry, exists bool) {
	if !exists {
		file.Status = "deleted"
		file.Entry = nil
		return
	}
	copied := entry
	file.Entry = &copied
	file.Status = "modified"
}

func entryOID(entry *bdynd.SnapshotFileEntry) string {
	if entry == nil {
		return ""
	}
	return entry.OID
}

func sideStatus(base bdynd.SnapshotFileEntry, hasBase bool, side bdynd.SnapshotFileEntry, hasSide bool) string {
	if !hasSide {
		if !hasBase {
			return "absent"
		}
		return "deleted"
	}
	if !hasBase {
		return "added"
	}
	if base.OID == side.OID {
		return "same"
	}
	return "modified"
}

func unionPaths(indexes ...map[string]bdynd.SnapshotFileEntry) []string {
	seen := map[string]struct{}{}
	var paths []string
	for _, index := range indexes {
		for path := range index {
			if _, ok := seen[path]; ok {
				continue
			}
			seen[path] = struct{}{}
			paths = append(paths, path)
		}
	}
	sort.Strings(paths)
	return paths
}

func oidOf(exists bool, entry bdynd.SnapshotFileEntry) string {
	if !exists {
		return ""
	}
	return entry.OID
}

func readObjectOrEmpty(ctx context.Context, store *timeline.Store, oid string) ([]byte, error) {
	if oid == "" {
		return nil, nil
	}
	return store.EnsureContentObject(ctx, oid)
}

func writeManifestEntry(store *timeline.Store, path string, data []byte, mode uint32) (bdynd.SnapshotFileEntry, error) {
	ref, err := store.WriteContentObject(data, "")
	if err != nil {
		return bdynd.SnapshotFileEntry{}, err
	}
	sum := sha256.Sum256(data)
	if mode == 0 {
		mode = 0o644
	}
	return bdynd.SnapshotFileEntry{Path: path, OID: ref.ObjectID, SHA256: hex.EncodeToString(sum[:]), Size: int64(len(data)), Mode: mode}, nil
}

func isBinary(data []byte) bool {
	for _, b := range data {
		if b == 0 {
			return true
		}
	}
	return false
}

// mergeText runs git's own three-way text merge. Exit status 1 means conflicts
// and stdout still holds the merged file with markers.
func mergeText(ours, base, theirs []byte) ([]byte, int, error) {
	dir, err := os.MkdirTemp("", "bdy-merge-")
	if err != nil {
		return nil, 0, err
	}
	defer os.RemoveAll(dir)
	write := func(name string, data []byte) (string, error) {
		path := filepath.Join(dir, name)
		return path, os.WriteFile(path, data, 0o644)
	}
	oursPath, err := write("ours", ours)
	if err != nil {
		return nil, 0, err
	}
	basePath, err := write("base", base)
	if err != nil {
		return nil, 0, err
	}
	theirsPath, err := write("theirs", theirs)
	if err != nil {
		return nil, 0, err
	}
	cmd := bdynd.GitCommand("", "merge-file", "-p", "--diff3", oursPath, basePath, theirsPath)
	stdout, err := cmd.Output()
	if err == nil {
		return stdout, 0, nil
	}
	var exit *exec.ExitError
	if errors.As(err, &exit) && exit.ExitCode() == 1 {
		return stdout, strings.Count(string(stdout), "<<<<<<<"), nil
	}
	return nil, 0, fmt.Errorf("git merge-file: %w", err)
}

// lineStats uses git's numstat for changed-line counts, falling back to a
// prefix/suffix estimate when git cannot diff the two blobs.
func lineStats(before, after []byte) (additions, deletions int) {
	if isBinary(before) || isBinary(after) {
		return 0, 0
	}
	dir, err := os.MkdirTemp("", "bdy-diff-")
	if err != nil {
		return estimateLineStats(before, after)
	}
	defer os.RemoveAll(dir)
	beforePath := filepath.Join(dir, "before")
	afterPath := filepath.Join(dir, "after")
	if err := os.WriteFile(beforePath, before, 0o644); err != nil {
		return estimateLineStats(before, after)
	}
	if err := os.WriteFile(afterPath, after, 0o644); err != nil {
		return estimateLineStats(before, after)
	}
	cmd := bdynd.GitCommand("", "diff", "--no-index", "--numstat", "--", beforePath, afterPath)
	out, err := cmd.Output()
	if err != nil && len(out) == 0 {
		return estimateLineStats(before, after)
	}
	var a, d int
	if _, err := fmt.Sscanf(strings.SplitN(string(out), "\n", 2)[0], "%d\t%d", &a, &d); err != nil {
		return estimateLineStats(before, after)
	}
	return a, d
}

func estimateLineStats(before, after []byte) (int, int) {
	beforeLines := splitLines(before)
	afterLines := splitLines(after)
	prefix := 0
	for prefix < len(beforeLines) && prefix < len(afterLines) && beforeLines[prefix] == afterLines[prefix] {
		prefix++
	}
	suffix := 0
	for suffix < len(beforeLines)-prefix && suffix < len(afterLines)-prefix &&
		beforeLines[len(beforeLines)-1-suffix] == afterLines[len(afterLines)-1-suffix] {
		suffix++
	}
	return len(afterLines) - prefix - suffix, len(beforeLines) - prefix - suffix
}

func splitLines(data []byte) []string {
	if len(data) == 0 {
		return nil
	}
	return strings.Split(strings.TrimSuffix(string(data), "\n"), "\n")
}

// ---- ancestry ----

type lineage struct {
	parents map[string][]string
}

func loadLineage(store *timeline.Store) (*lineage, error) {
	nodes, err := store.ListAllNodes()
	if err != nil {
		return nil, err
	}
	merges, err := store.DB.AllMergeSources()
	if err != nil {
		return nil, err
	}
	parents := make(map[string][]string, len(nodes))
	for _, node := range nodes {
		chain := make([]string, 0, 1+len(merges[node.CommitID]))
		if node.ParentID != "" {
			chain = append(chain, node.ParentID)
		}
		chain = append(chain, merges[node.CommitID]...)
		parents[node.CommitID] = chain
	}
	return &lineage{parents: parents}, nil
}

// classify names how theirs sits relative to ours. contained means ours
// already includes theirs, fast_forward means ours is a strict ancestor.
func (l *lineage) classify(oursID, theirsID string) (string, string) {
	if oursID == theirsID {
		return "same", oursID
	}
	oursAncestors := l.ancestors(oursID)
	theirsAncestors := l.ancestors(theirsID)
	if _, ok := oursAncestors[theirsID]; ok {
		return "contained", theirsID
	}
	if _, ok := theirsAncestors[oursID]; ok {
		return "fast_forward", oursID
	}
	best := ""
	bestDepth := -1
	depthMemo := map[string]int{}
	for id := range oursAncestors {
		if _, ok := theirsAncestors[id]; !ok {
			continue
		}
		depth := l.depth(id, depthMemo)
		if depth > bestDepth {
			best, bestDepth = id, depth
		}
	}
	if best == "" {
		return "unrelated", ""
	}
	return "diverged", best
}

func (l *lineage) ancestors(id string) map[string]struct{} {
	out := map[string]struct{}{}
	stack := []string{id}
	for len(stack) > 0 {
		cur := stack[len(stack)-1]
		stack = stack[:len(stack)-1]
		if _, ok := out[cur]; ok {
			continue
		}
		out[cur] = struct{}{}
		stack = append(stack, l.parents[cur]...)
	}
	return out
}

func (l *lineage) depth(id string, memo map[string]int) int {
	if value, ok := memo[id]; ok {
		return value
	}
	best := 0
	for _, parent := range l.parents[id] {
		if d := l.depth(parent, memo) + 1; d > best {
			best = d
		}
	}
	memo[id] = best
	return best
}

// ---- apply ----

func (c *core) mergeApply(ctx context.Context, p mergeApplyParams) (mergeApplyResult, error) {
	r, err := c.ensureRepo(p.Root)
	if err != nil {
		return mergeApplyResult{}, err
	}
	store, err := c.localStore(*r)
	if err != nil {
		return mergeApplyResult{}, err
	}
	if err := c.consumeGitEvents(ctx, *r, store); err != nil {
		return mergeApplyResult{}, err
	}
	plan, oursNode, theirsNode, files, err := buildMergePlan(ctx, *r, store, p.Ours, p.Theirs)
	if err != nil {
		return mergeApplyResult{}, err
	}
	result := mergeApplyResult{Relation: plan.Relation, Conflicts: plan.Conflicts, FilesChanged: len(files)}
	conflictPaths := make([]string, 0, plan.Conflicts)
	for _, file := range files {
		if file.Conflict != "" {
			conflictPaths = append(conflictPaths, file.Path)
		}
	}
	sort.Strings(conflictPaths)
	result.ConflictPaths = conflictPaths

	policy := strings.TrimSpace(p.ConflictPolicy)
	if policy == "" {
		policy = "abort"
	}
	if policy != "abort" && policy != "markers" {
		return mergeApplyResult{}, fmt.Errorf("未知的冲突策略 %q（仅支持 abort / markers）", policy)
	}
	if plan.Conflicts > 0 && policy == "abort" {
		result.Message = fmt.Sprintf("合并有 %d 处冲突，未写入", plan.Conflicts)
		return result, nil
	}
	if bdynd.LooksLikeWawMonorepo(r.Root) {
		return mergeApplyResult{}, fmt.Errorf("refusing to merge into the running WAW monorepo in place; use an isolated worktree")
	}
	if dirty, paths, err := workingTreeDrift(*r, store, oursNode.ManifestOID); err != nil {
		return mergeApplyResult{}, err
	} else if dirty {
		return mergeApplyResult{}, fmt.Errorf("工作区有未快照的改动（%s），先快照或还原当前文件再合并", strings.Join(paths, "、"))
	}
	if policy == "markers" {
		if err := writeMergeMarkers(*r, files); err != nil {
			return mergeApplyResult{}, err
		}
		result.Markers = true
		result.Message = fmt.Sprintf("已写入冲突标记（%d 个冲突文件），未生成节点", plan.Conflicts)
		return result, nil
	}

	_, oursManifest, err := loadNodeManifest(ctx, *r, store, p.Ours)
	if err != nil {
		return mergeApplyResult{}, err
	}
	manifestOID, entries, err := writeMergedManifest(store, oursManifest, files)
	if err != nil {
		return mergeApplyResult{}, err
	}
	if err := bdynd.RestoreWorkingTreeManifest(ctx, *r, store, manifestOID); err != nil {
		return mergeApplyResult{}, err
	}

	commitID := mergeNodeID(p.Ours, p.Theirs, manifestOID)
	if existing, err := store.DB.NodeByID(commitID); err != nil {
		return mergeApplyResult{}, err
	} else if existing.CommitID != "" {
		return mergeApplyResult{}, fmt.Errorf("这次合并在时间线里已存在（节点 %s）", commitID)
	}
	branch := oursNode.Branch
	seq, err := store.LastNodeSeq(branch)
	if err != nil {
		return mergeApplyResult{}, err
	}
	message := strings.TrimSpace(p.Message)
	if message == "" {
		message = fmt.Sprintf("合并 %s 到 %s", shortNodeLabel(theirsNode), shortNodeLabel(oursNode))
	}
	conversation := p.Conversation
	if len(conversation) == 0 || string(conversation) == "null" {
		conversation, _ = store.LoadConversationJSON(oursNode.CommitID)
	}
	if len(conversation) == 0 {
		conversation = json.RawMessage(`{"llmMessages":[],"uiMessages":[],"checkpoint":null}`)
	}
	node := timeline.NodeMeta{
		CommitID:      commitID,
		ParentID:      oursNode.CommitID,
		Branch:        branch,
		Seq:           seq + 1,
		Author:        authorOf(*r),
		TimestampMs:   uint64(time.Now().UnixMilli()),
		Message:       message,
		ManifestOID:   manifestOID,
		FormatVersion: 1,
		Kind:          timeline.NodeKindNative,
		MergeSources:  []string{theirsNode.CommitID},
	}
	if err := store.AppendNode(ctx, node); err != nil {
		return mergeApplyResult{}, err
	}
	blockID := "node-" + node.CommitID
	refs := make([]timeline.ObjectRef, 0, len(entries)+1)
	for _, entry := range entries {
		refs = append(refs, timeline.ObjectRef{ObjectID: entry.OID, Size: uint64(entry.Size), SHA256: entry.SHA256})
	}
	if err := store.DB.RecordObjectsBatch(refs, blockID); err != nil {
		return mergeApplyResult{}, err
	}
	var ops []timeline.DeltaOp
	convRef, err := store.WriteConversationBlob(conversation, blockID)
	if err != nil {
		return mergeApplyResult{}, err
	}
	ops = append(ops, timeline.ConversationOp(convRef.ObjectID))
	refs = append(refs, convRef)
	if _, err := store.FlushNode(ctx, node, ops, refs); err != nil {
		return mergeApplyResult{}, err
	}
	if err := store.UpdateRef(ctx, branch, node.CommitID); err != nil {
		return mergeApplyResult{}, err
	}
	if err := store.UpdateRef(ctx, "HEAD", node.CommitID); err != nil {
		return mergeApplyResult{}, err
	}
	oids := make([]string, 0, len(refs))
	for _, ref := range refs {
		oids = append(oids, ref.ObjectID)
	}
	result.Applied = true
	result.CommitID = node.CommitID
	result.ParentID = node.ParentID
	result.Branch = node.Branch
	result.Seq = node.Seq
	result.Message = node.Message
	result.Sync = c.afterLocalSnapshot(ctx, store, *r, timeline.PendingSync{
		CommitID:  node.CommitID,
		BlockID:   blockID,
		Branch:    node.Branch,
		ObjectIDs: oids,
		RequestID: timeline.RequestID(ctx),
	})
	return result, nil
}

func shortNodeLabel(node timeline.NodeMeta) string {
	message := strings.TrimSpace(node.Message)
	if message == "" {
		message = node.CommitID
	}
	return fmt.Sprintf("%s（#%d）", message, node.Seq)
}

func mergeNodeID(ours, theirs, manifestOID string) string {
	sum := sha256.Sum256([]byte("merge\x00" + ours + "\x00" + theirs + "\x00" + manifestOID))
	return "merge:" + hex.EncodeToString(sum[:12])
}

func writeMergedManifest(store *timeline.Store, base bdynd.SnapshotManifest, files []mergedFile) (string, []bdynd.SnapshotFileEntry, error) {
	// The merged snapshot is the whole ours-side tree with the resolved
	// changes applied; restoring only the changed paths would delete the rest.
	byPath := manifestIndex(base)
	for _, file := range files {
		if file.Status == "conflict" {
			continue
		}
		if file.Entry == nil {
			delete(byPath, file.Path)
			continue
		}
		entry := *file.Entry
		if file.Data != nil {
			sum := sha256.Sum256(file.Data)
			entry.SHA256 = hex.EncodeToString(sum[:])
			entry.Size = int64(len(file.Data))
		}
		byPath[file.Path] = entry
	}
	entries := make([]bdynd.SnapshotFileEntry, 0, len(byPath))
	for _, entry := range byPath {
		entries = append(entries, entry)
	}
	sort.Slice(entries, func(i, j int) bool { return entries[i].Path < entries[j].Path })
	manifest := bdynd.SnapshotManifest{Version: 1, Files: entries}
	if err := validateManifestPaths(manifest); err != nil {
		return "", nil, err
	}
	payload, err := json.Marshal(manifest)
	if err != nil {
		return "", nil, err
	}
	ref, err := store.WriteContentObject(payload, "")
	if err != nil {
		return "", nil, err
	}
	return ref.ObjectID, entries, nil
}

func validateManifestPaths(manifest bdynd.SnapshotManifest) error {
	for _, entry := range manifest.Files {
		if _, err := bdynd.ValidateRestorePathForHost(entry.Path, bdynd.IgnoreMatcher{}); err != nil {
			return fmt.Errorf("合并结果包含不安全的路径 %q: %w", entry.Path, err)
		}
	}
	return nil
}

func writeMergeMarkers(r bdynd.Repo, files []mergedFile) error {
	ignore, err := bdynd.LoadIgnore(r)
	if err != nil {
		return err
	}
	validated := make([]mergedFile, len(files))
	for i, file := range files {
		clean, err := bdynd.ValidateRestorePathForHost(file.Path, ignore)
		if err != nil {
			return fmt.Errorf("合并结果包含不安全的路径 %q: %w", file.Path, err)
		}
		file.Path = clean
		validated[i] = file
	}
	for _, file := range validated {
		if err := bdynd.EnsureNoSymlinkComponents(r.Root, file.Path); err != nil {
			return err
		}
		if file.Conflict != "" {
			// Binary and delete/modify conflicts have no text layout to merge.
			// Keep the ours-side file exactly as it is: deleting it would lose
			// the user's data. Content conflicts carry the marker bytes.
			if file.Entry == nil || file.Data == nil {
				continue
			}
		} else if file.Entry == nil {
			// Only a resolved deletion removes the file (one side deleted it
			// while the other left the base unchanged). Conflicts never do.
			if err := bdynd.RemoveFileNoFollow(r.Root, file.Path); err != nil {
				return err
			}
			continue
		}
		if file.Data == nil {
			// A resolved entry whose bytes were not loaded; the worktree already
			// matches the ours manifest, so there is nothing to write.
			continue
		}
		if err := bdynd.WriteFileNoFollow(r.Root, file.Path, file.Data, os.FileMode(file.Entry.Mode)&0o777); err != nil {
			return err
		}
	}
	return nil
}

// workingTreeDrift compares the managed working tree against the base node's
// manifest so a merge never silently overwrites edits made after that snapshot.
func workingTreeDrift(r bdynd.Repo, store *timeline.Store, manifestOID string) (bool, []string, error) {
	manifest, err := bdynd.ReadSnapshotManifest(store, manifestOID)
	if err != nil {
		return false, nil, err
	}
	ignore, err := bdynd.LoadIgnore(r)
	if err != nil {
		return false, nil, err
	}
	wanted := manifestIndex(manifest)
	var dirty []string
	for _, entry := range manifest.Files {
		data, err := os.ReadFile(filepath.Join(r.Root, filepath.FromSlash(entry.Path)))
		if err != nil {
			dirty = append(dirty, entry.Path)
			continue
		}
		sum := sha256.Sum256(data)
		if hex.EncodeToString(sum[:]) != entry.SHA256 {
			dirty = append(dirty, entry.Path)
		}
	}
	err = filepath.WalkDir(r.Root, func(path string, d fs.DirEntry, walkErr error) error {
		if walkErr != nil {
			return walkErr
		}
		rel, err := filepath.Rel(r.Root, path)
		if err != nil {
			return err
		}
		rel = filepath.ToSlash(rel)
		if rel == "." {
			return nil
		}
		if d.IsDir() {
			if ignore.Ignored(rel, true) {
				return filepath.SkipDir
			}
			return nil
		}
		if ignore.Ignored(rel, false) || d.Type()&os.ModeSymlink != 0 || !d.Type().IsRegular() {
			return nil
		}
		if _, ok := wanted[rel]; !ok {
			dirty = append(dirty, rel)
		}
		return nil
	})
	if err != nil {
		return false, nil, err
	}
	sort.Strings(dirty)
	if len(dirty) > 5 {
		dirty = append(dirty[:5], "…")
	}
	return len(dirty) > 0, dirty, nil
}
