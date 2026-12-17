package bdynd

import (
	"bufio"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"time"

	"baiduyunStorage/internal/bdynd/timeline"
)

const gitBranchesFileName = "git-branches.tsv"

// GitBranchEvent is one local branch creation recorded by the Git
// reference-transaction hook: the new branch name and the commit it pointed
// at when it was created.
type GitBranchEvent struct {
	Branch string
	SHA    string
	TimeMs int64
}

func (r Repo) GitBranchesPath() string {
	return filepath.Join(r.Dir, gitBranchesFileName)
}

// ReadGitBranchEvents reads the append-only branch event queue. The hook writes
// Git-safe identifiers only (no JSON), so parsing is a plain TSV split.
func ReadGitBranchEvents(r Repo) ([]GitBranchEvent, error) {
	f, err := os.Open(r.GitBranchesPath())
	if os.IsNotExist(err) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	defer f.Close()
	var out []GitBranchEvent
	scanner := bufio.NewScanner(f)
	for scanner.Scan() {
		parts := strings.Split(scanner.Text(), "\t")
		if len(parts) != 3 {
			continue
		}
		branch := strings.TrimSpace(parts[0])
		sha := strings.TrimSpace(parts[1])
		if branch == "" || !validGitSHA(sha) {
			continue
		}
		var ms int64
		_, _ = fmt.Sscan(parts[2], &ms)
		out = append(out, GitBranchEvent{Branch: branch, SHA: sha, TimeMs: ms})
	}
	return out, scanner.Err()
}

// GitBranchForkNodeID derives the timeline node id for a branch creation.
// It is deterministic so replaying the event queue is idempotent: the same
// branch created twice at the same base is one fork node.
func GitBranchForkNodeID(branch, baseSHA string) string {
	sum := sha256.Sum256([]byte(branch + "\x00" + baseSHA))
	return "fork:" + hex.EncodeToString(sum[:])[:16]
}

// PendingGitBranchEvents returns branch creations that have no timeline node
// yet, in file order. Read-only: it never appends nodes.
func PendingGitBranchEvents(r Repo, store *timeline.Store) ([]GitBranchEvent, error) {
	events, err := ReadGitBranchEvents(r)
	if err != nil {
		return nil, err
	}
	pending := make([]GitBranchEvent, 0, len(events))
	seen := map[string]struct{}{}
	for _, ev := range events {
		if r.branchEventIsInitialCommit(ev) {
			continue
		}
		id := GitBranchForkNodeID(ev.Branch, ev.SHA)
		if _, dup := seen[id]; dup {
			continue
		}
		seen[id] = struct{}{}
		node, err := store.DB.NodeByID(id)
		if err != nil {
			return nil, err
		}
		if node.CommitID == "" {
			pending = append(pending, ev)
		}
	}
	return pending, nil
}

// branchEventIsInitialCommit reports the default branch's unborn-branch first
// commit. Git creates refs/heads/<default> from all zeros then, which is a root
// commit, not a fork: the timeline root node already represents it.
func (r Repo) branchEventIsInitialCommit(ev GitBranchEvent) bool {
	if ev.Branch != r.Config.DefaultBranch || !validGitSHA(ev.SHA) {
		return false
	}
	listing, err := gitOutput(r.Root, "rev-list", "--parents", "-n", "1", ev.SHA, "--")
	if err != nil {
		return false
	}
	return len(strings.Fields(listing)) <= 1
}

// ConsumeGitBranchEvents turns every unconsumed branch creation into a native
// timeline fork node anchored at the commit the branch started from. It never
// moves HEAD, never checks anything out, and never writes a conversation: the
// branch itself is the user's Git action, the node only records where it began.
func ConsumeGitBranchEvents(ctx context.Context, r Repo, store *timeline.Store) ([]timeline.NodeMeta, error) {
	if store == nil {
		return nil, fmt.Errorf("timeline store is required")
	}
	events, err := PendingGitBranchEvents(r, store)
	if err != nil {
		return nil, err
	}
	created := make([]timeline.NodeMeta, 0, len(events))
	for _, ev := range events {
		node, ok, err := appendGitBranchForkNode(ctx, r, store, ev)
		if err != nil {
			return created, err
		}
		if ok {
			created = append(created, node)
		}
	}
	return created, nil
}

func appendGitBranchForkNode(ctx context.Context, r Repo, store *timeline.Store, ev GitBranchEvent) (timeline.NodeMeta, bool, error) {
	id := GitBranchForkNodeID(ev.Branch, ev.SHA)
	existing, err := store.DB.NodeByID(id)
	if err != nil {
		return timeline.NodeMeta{}, false, err
	}
	if existing.CommitID != "" {
		return existing, false, nil
	}
	parent := resolveForkParent(r, store, ev.SHA)
	parentID := ""
	parentBranch := ""
	if parent != nil {
		parentID = parent.CommitID
		parentBranch = parent.Branch
	}
	manifestOID := ""
	var refs []timeline.ObjectRef
	// A missing or unreadable base commit still yields a visible fork node; it
	// is simply not restorable (no manifest).
	if manRef, manRefs, err := CaptureGitCommitManifest(ctx, r, store, ev.SHA); err == nil {
		manifestOID = manRef.ObjectID
		refs = manRefs
	}
	seq, err := store.LastNodeSeq(ev.Branch)
	if err != nil {
		return timeline.NodeMeta{}, false, err
	}
	timeMs := ev.TimeMs
	if timeMs == 0 {
		timeMs = time.Now().UnixMilli()
	}
	base8 := shortSHA(ev.SHA)
	if len(base8) > 8 {
		base8 = base8[:8]
	}
	from := parentBranch
	if from == "" {
		from = base8
	}
	node := timeline.NodeMeta{
		CommitID:      id,
		ParentID:      parentID,
		Branch:        ev.Branch,
		Seq:           seq + 1,
		Author:        "git",
		TimestampMs:   uint64(timeMs),
		Message:       fmt.Sprintf("Git 分支 %s 从 %s 分叉", ev.Branch, from),
		GitSHA:        ev.SHA,
		GitParentSHA:  gitParentSHA(r.Root, ev.SHA),
		ManifestOID:   manifestOID,
		FormatVersion: gitTimelineFormatVersion,
		Kind:          timeline.NodeKindNative,
	}
	if err := store.AppendNode(ctx, node); err != nil {
		return timeline.NodeMeta{}, false, err
	}
	blockID := "node-" + node.CommitID
	if err := store.DB.RecordObjectsBatch(refs, blockID); err != nil {
		return timeline.NodeMeta{}, false, err
	}
	if _, err := store.FlushNode(ctx, node, nil, refs); err != nil {
		return timeline.NodeMeta{}, false, err
	}
	// Only seed the branch ref when the branch has no native node yet. A later
	// snapshot on that branch must stay the newest thing the ref points at.
	latest, err := store.LatestNativeNodeOnBranch(ev.Branch)
	if err != nil {
		return timeline.NodeMeta{}, false, err
	}
	if latest == nil || latest.CommitID == node.CommitID {
		if err := store.UpdateRef(ctx, ev.Branch, node.CommitID); err != nil {
			return timeline.NodeMeta{}, false, err
		}
	}
	store.Log.Log(ctx, timeline.LogEvent{
		Op:      "tree.branch.fork",
		BlockID: blockID,
		Message: node.Message,
	})
	return node, true, nil
}

// resolveForkParent finds the native node that best represents the commit the
// branch started from: a snapshot taken exactly at that commit first, then the
// nearest ancestor that has one. Empty means the branch has no anchor.
func resolveForkParent(r Repo, store *timeline.Store, base string) *timeline.NodeMeta {
	if node, err := store.DB.NativeNodeByGitSHA(base); err == nil && node.CommitID != "" {
		return &node
	}
	for _, sha := range GitAncestorSHAs(r.Root, base, 5000) {
		if sha == base {
			continue
		}
		if node, err := store.DB.NativeNodeByGitSHA(sha); err == nil && node.CommitID != "" {
			return &node
		}
	}
	return nil
}

func gitParentSHA(root, sha string) string {
	if !validGitSHA(sha) {
		return ""
	}
	parent, err := gitOutput(root, "rev-parse", sha+"^")
	if err != nil {
		return ""
	}
	return parent
}
