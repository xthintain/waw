package bdynd

import (
	"context"
	"fmt"
	"strconv"
	"strings"

	"baiduyunStorage/internal/bdynd/timeline"
)

const initialGitCommitMessage = "engineering-tree: initial snapshot"

// EnsureInitialGitCommit runs a local git init and one commit of the working
// tree. It refuses to run if .git already exists.
func EnsureInitialGitCommit(root string, r Repo) error {
	if HasGit(root) {
		return fmt.Errorf("refusing git init: repository already exists")
	}
	if err := gitRun(root, "init", "--initial-branch=main"); err != nil {
		return err
	}
	if err := gitRun(root, "config", "--local", "user.name", "WebUI Agent"); err != nil {
		return err
	}
	if err := gitRun(root, "config", "--local", "user.email", "agent@localhost"); err != nil {
		return err
	}
	if err := excludeBdyndFromGit(root); err != nil {
		return err
	}
	if err := gitRun(root, "add", "-A"); err != nil {
		return err
	}
	if err := gitRun(root, "commit", "--allow-empty", "-m", initialGitCommitMessage); err != nil {
		return err
	}
	return InstallGitHooks(root, r)
}

type gitRev struct {
	SHA     string
	Parents []string
	Branch  string
	Author  string
	Subject string
	TimeMs  int64
}

func localBranchTips(root string) ([]struct{ Name, SHA string }, error) {
	out, err := gitOutput(root, "for-each-ref", "--format=%(refname:short)%09%(objectname)", "refs/heads")
	if err != nil {
		return nil, err
	}
	var tips []struct{ Name, SHA string }
	for _, line := range strings.Split(out, "\n") {
		line = strings.TrimSpace(line)
		if line == "" {
			continue
		}
		parts := strings.SplitN(line, "\t", 2)
		if len(parts) != 2 || parts[1] == "" {
			continue
		}
		tips = append(tips, struct{ Name, SHA string }{Name: parts[0], SHA: parts[1]})
	}
	return tips, nil
}

// ImportLocalGitHistory writes pointer nodes for every commit reachable from
// local branches. It never captures per-commit file manifests.
func ImportLocalGitHistory(ctx context.Context, r Repo, store *timeline.Store) (int, error) {
	if store == nil {
		return 0, fmt.Errorf("timeline store is required")
	}
	tips, err := localBranchTips(r.Root)
	if err != nil {
		return 0, err
	}
	if len(tips) == 0 {
		return 0, nil
	}
	bySHA := map[string]*gitRev{}
	order := make([]string, 0)
	for _, tip := range tips {
		listing, err := gitOutput(r.Root, "rev-list", "--parents", "--topo-order", "--reverse", "refs/heads/"+tip.Name, "--")
		if err != nil {
			return 0, fmt.Errorf("rev-list %s: %w", tip.Name, err)
		}
		for _, line := range strings.Split(listing, "\n") {
			fields := strings.Fields(line)
			if len(fields) == 0 {
				continue
			}
			sha := fields[0]
			rec, ok := bySHA[sha]
			if !ok {
				rec = &gitRev{SHA: sha, Parents: append([]string{}, fields[1:]...)}
				bySHA[sha] = rec
				order = append(order, sha)
			}
			if rec.Branch == "" {
				rec.Branch = tip.Name
			}
		}
	}
	consumed := 0
	for _, sha := range order {
		rec := bySHA[sha]
		if rec.Author == "" {
			author, subject, unix, err := gitCommitMeta(r.Root, sha)
			if err != nil {
				return consumed, err
			}
			rec.Author = author
			rec.Subject = subject
			rec.TimeMs = unix * 1000
		}
		created, err := appendGitPointerNode(ctx, r, store, rec)
		if err != nil {
			return consumed, err
		}
		if created {
			consumed++
		}
	}
	for _, tip := range tips {
		node, err := store.DB.GitNodeByGitSHA(tip.SHA)
		if err != nil || node.GitSHA == "" {
			continue
		}
		if err := store.UpdateRef(ctx, "git/"+tip.Name, node.CommitID); err != nil {
			return consumed, err
		}
	}
	return consumed, nil
}

// SyncGitHistory imports every commit reachable from local branches that the
// timeline does not know yet, then refreshes the git/<branch> refs.
//
// This is the refs-based backstop for the hook queue: a commit made while the
// post-commit hook was missing (a user hook replaced ours, a hookless clone)
// still becomes a node on the next read. Unlike ImportLocalGitHistory it asks
// Git for metadata of NEW commits only, so running it on every tree read stays
// cheap; it never captures file manifests (git nodes remain pointers).
func SyncGitHistory(ctx context.Context, r Repo, store *timeline.Store) (int, error) {
	if store == nil {
		return 0, fmt.Errorf("timeline store is required")
	}
	if !HasGit(r.Root) {
		return 0, nil
	}
	tips, err := localBranchTips(r.Root)
	if err != nil || len(tips) == 0 {
		return 0, err
	}
	nodes, err := store.ListAllNodes()
	if err != nil {
		return 0, err
	}
	known := make(map[string]struct{}, len(nodes))
	for _, node := range nodes {
		if node.GitSHA != "" {
			known[node.GitSHA] = struct{}{}
		}
	}
	bySHA := map[string]*gitRev{}
	order := make([]string, 0)
	for _, tip := range tips {
		listing, err := gitOutput(r.Root, "rev-list", "--parents", "--topo-order", "--reverse", "refs/heads/"+tip.Name, "--")
		if err != nil {
			return 0, fmt.Errorf("rev-list %s: %w", tip.Name, err)
		}
		for _, line := range strings.Split(listing, "\n") {
			fields := strings.Fields(line)
			if len(fields) == 0 {
				continue
			}
			sha := fields[0]
			rec, ok := bySHA[sha]
			if !ok {
				rec = &gitRev{SHA: sha, Parents: append([]string{}, fields[1:]...)}
				bySHA[sha] = rec
				order = append(order, sha)
			}
			if rec.Branch == "" {
				rec.Branch = tip.Name
			}
		}
	}
	pending := make([]string, 0, len(order))
	for _, sha := range order {
		if _, ok := known[sha]; !ok {
			pending = append(pending, sha)
		}
	}
	if err := fillGitCommitMeta(r.Root, bySHA, pending); err != nil {
		return 0, err
	}
	imported := 0
	// Parent first: a node whose parent is also being imported must be written
	// after it, or the child hangs off an empty parent. A parent outside the
	// walk (shallow clone) or already in the timeline does not block.
	remaining := pending
	for len(remaining) > 0 {
		next := make([]string, 0, len(remaining))
		progress := false
		for _, sha := range remaining {
			rec := bySHA[sha]
			ready := true
			for _, parent := range rec.Parents {
				if parent == "" {
					continue
				}
				if _, inWalk := bySHA[parent]; !inWalk {
					continue
				}
				if _, done := known[parent]; !done {
					ready = false
					break
				}
			}
			if !ready {
				next = append(next, sha)
				continue
			}
			created, err := appendGitPointerNode(ctx, r, store, rec)
			if err != nil {
				return imported, err
			}
			known[sha] = struct{}{}
			progress = true
			if created {
				imported++
			}
		}
		if !progress {
			// A reshaped history (a replaced commit whose old parent is gone):
			// append the rest as it stands rather than looping forever.
			for _, sha := range next {
				created, err := appendGitPointerNode(ctx, r, store, bySHA[sha])
				if err != nil {
					return imported, err
				}
				known[sha] = struct{}{}
				if created {
					imported++
				}
			}
			break
		}
		remaining = next
	}
	for _, tip := range tips {
		node, err := store.DB.GitNodeByGitSHA(tip.SHA)
		if err != nil || node.GitSHA == "" {
			continue
		}
		if err := store.UpdateRef(ctx, "git/"+tip.Name, node.CommitID); err != nil {
			return imported, err
		}
	}
	return imported, nil
}

// fillGitCommitMeta reads author/subject/time for the given commits in
// batches. One `git log --no-walk` per batch instead of a subprocess per
// commit keeps a first sync of a long history in the tens of milliseconds.
func fillGitCommitMeta(root string, bySHA map[string]*gitRev, shas []string) error {
	const batchSize = 200
	for start := 0; start < len(shas); start += batchSize {
		end := start + batchSize
		if end > len(shas) {
			end = len(shas)
		}
		args := []string{"log", "--no-walk=unsorted", "--format=%H%x1f%an%x1f%ct%x1f%s"}
		for _, sha := range shas[start:end] {
			if validGitSHA(sha) {
				args = append(args, sha)
			}
		}
		out, err := gitOutput(root, args...)
		if err != nil {
			return err
		}
		for _, line := range strings.Split(out, "\n") {
			fields := strings.SplitN(line, "\x1f", 4)
			if len(fields) != 4 {
				continue
			}
			rec := bySHA[fields[0]]
			if rec == nil {
				continue
			}
			rec.Author = fields[1]
			unix, _ := strconv.ParseInt(fields[2], 10, 64)
			rec.TimeMs = unix * 1000
			rec.Subject = fields[3]
		}
	}
	return nil
}

// MaterializeTimelineRootManifests captures the full filtered file tree of
// every timeline-root git commit (no parent node). Later commits stay pointers.
func MaterializeTimelineRootManifests(ctx context.Context, r Repo, store *timeline.Store) (int, error) {
	if store == nil {
		return 0, fmt.Errorf("timeline store is required")
	}
	nodes, err := store.ListAllNodes()
	if err != nil {
		return 0, err
	}
	filled := 0
	for _, node := range nodes {
		if !node.IsGitCommit() || node.GitSHA == "" || node.ManifestOID != "" || node.ParentID != "" {
			continue
		}
		manRef, refs, err := CaptureGitCommitManifest(ctx, r, store, node.GitSHA)
		if err != nil {
			return filled, fmt.Errorf("capture root %s: %w", node.GitSHA, err)
		}
		node.ManifestOID = manRef.ObjectID
		if err := store.AppendNode(ctx, node); err != nil {
			return filled, err
		}
		blockID := "node-" + node.CommitID
		if err := store.DB.RecordObjectsBatch(refs, blockID); err != nil {
			return filled, err
		}
		if _, err := store.FlushNode(ctx, node, nil, refs); err != nil {
			return filled, err
		}
		filled++
	}
	return filled, nil
}

func gitCommitMeta(root, sha string) (author, subject string, unix int64, err error) {
	if !validGitSHA(sha) {
		return "", "", 0, fmt.Errorf("invalid git sha %q", sha)
	}
	out, err := gitOutput(root, "show", "-s", "--format=%an%x09%s%x09%ct", sha, "--")
	if err != nil {
		return "", "", 0, err
	}
	parts := strings.SplitN(out, "\t", 3)
	author = parts[0]
	if len(parts) > 1 {
		subject = parts[1]
	}
	if len(parts) > 2 {
		unix, _ = strconv.ParseInt(parts[2], 10, 64)
	}
	return author, subject, unix, nil
}

func appendGitPointerNode(ctx context.Context, r Repo, store *timeline.Store, rec *gitRev) (bool, error) {
	return appendGitPointerNodeFrom(ctx, r, store, rec, "")
}

// ImportGitCommitsAfter imports only commits reachable from ref but not from
// sinceSHA, in parent-before-child order. This is the timeline's "节点增量":
// the anchor node itself is not moved; new commits become children of it.
// A commit whose Git parent was never imported (the walk starts at the anchor)
// attaches to fallbackParentID instead of becoming a new root.
func ImportGitCommitsAfter(ctx context.Context, r Repo, store *timeline.Store, sinceSHA, ref, fallbackParentID string) (int, []timeline.NodeMeta, error) {
	if store == nil {
		return 0, nil, fmt.Errorf("timeline store is required")
	}
	sinceSHA = strings.TrimSpace(sinceSHA)
	if sinceSHA == "" {
		return 0, nil, fmt.Errorf("anchor commit has no git sha")
	}
	if !validGitSHA(sinceSHA) {
		return 0, nil, fmt.Errorf("invalid anchor git sha %q", sinceSHA)
	}
	ref = strings.TrimSpace(ref)
	if ref == "" {
		ref = GitCurrentBranch(r.Root)
	}
	if ref == "" {
		ref = DefaultBranch
	}
	if strings.HasPrefix(ref, "-") || strings.ContainsAny(ref, "\x00\n\r") {
		return 0, nil, fmt.Errorf("invalid git ref %q", ref)
	}
	listing, err := gitOutput(r.Root, "rev-list", "--parents", "--reverse", "--topo-order", sinceSHA+".."+ref, "--")
	if err != nil {
		return 0, nil, fmt.Errorf("rev-list %s..%s: %w", sinceSHA, ref, err)
	}
	imported := 0
	nodes := make([]timeline.NodeMeta, 0)
	tipSHA := ""
	for _, line := range strings.Split(listing, "\n") {
		fields := strings.Fields(line)
		if len(fields) == 0 {
			continue
		}
		sha := fields[0]
		tipSHA = sha
		author, subject, unix, err := gitCommitMeta(r.Root, sha)
		if err != nil {
			return imported, nodes, err
		}
		rec := &gitRev{SHA: sha, Parents: append([]string{}, fields[1:]...), Branch: ref, Author: author, Subject: subject, TimeMs: unix * 1000}
		created, err := appendGitPointerNodeFrom(ctx, r, store, rec, fallbackParentID)
		if err != nil {
			return imported, nodes, err
		}
		if !created {
			continue
		}
		imported++
		node, err := store.DB.GitNodeByGitSHA(sha)
		if err == nil && node.GitSHA != "" {
			nodes = append(nodes, node)
		}
	}
	if tipSHA != "" {
		node, err := store.DB.GitNodeByGitSHA(tipSHA)
		if err == nil && node.GitSHA != "" {
			_ = store.UpdateRef(ctx, "git/"+ref, node.CommitID)
		}
	}
	return imported, nodes, nil
}

func appendGitPointerNodeFrom(ctx context.Context, r Repo, store *timeline.Store, rec *gitRev, fallbackParentID string) (bool, error) {
	existing, err := store.DB.GitNodeByGitSHA(rec.SHA)
	if err != nil {
		return false, err
	}
	if existing.GitSHA != "" {
		return false, nil
	}
	branch := strings.TrimSpace(rec.Branch)
	if branch == "" {
		branch = r.Config.DefaultBranch
	}
	if branch == "" {
		branch = DefaultBranch
	}
	seq, err := store.LastNodeSeq(branch)
	if err != nil {
		return false, err
	}
	parentID := ""
	if len(rec.Parents) > 0 && rec.Parents[0] != "" {
		parent, err := store.DB.GitNodeByGitSHA(rec.Parents[0])
		if err != nil {
			return false, err
		}
		if parent.GitSHA != "" {
			parentID = parent.CommitID
		} else if fallbackParentID != "" {
			parentID = fallbackParentID
		}
	} else if fallbackParentID != "" {
		parentID = fallbackParentID
	}
	parentSHA := ""
	if len(rec.Parents) > 0 {
		parentSHA = rec.Parents[0]
	}
	// A merge commit's remaining parents become merge edges so the node tree
	// can draw both sides of the merge. Parents that were never imported
	// (shallow clone, walk anchored elsewhere) are skipped.
	var mergeSources []string
	if len(rec.Parents) > 1 {
		for _, sha := range rec.Parents[1:] {
			parent, err := store.DB.GitNodeByGitSHA(sha)
			if err != nil {
				return false, err
			}
			if parent.GitSHA != "" {
				mergeSources = append(mergeSources, parent.CommitID)
			}
		}
	}
	node := timeline.NodeMeta{
		CommitID:      gitTimelineNodeID(rec.SHA),
		ParentID:      parentID,
		Branch:        branch,
		Seq:           seq + 1,
		Author:        rec.Author,
		TimestampMs:   uint64(rec.TimeMs),
		Message:       rec.Subject,
		GitSHA:        rec.SHA,
		GitParentSHA:  parentSHA,
		MergeSources:  mergeSources,
		FormatVersion: gitTimelineFormatVersion,
		Kind:          timeline.NodeKindGitCommit,
	}
	if err := store.AppendNode(ctx, node); err != nil {
		return false, err
	}
	if _, err := store.FlushNode(ctx, node, nil, nil); err != nil {
		return false, err
	}
	return true, nil
}
