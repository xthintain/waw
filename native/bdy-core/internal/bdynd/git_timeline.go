package bdynd

import (
	"context"
	"fmt"
	"strings"

	"baiduyunStorage/internal/bdynd/timeline"
)

const gitTimelineFormatVersion uint64 = 1

// ConsumeGitCommitEvents converts hook-recorded real Git commits into local
// timeline nodes. It is deliberately local-only: the post-commit hook remains
// fast and the caller decides when pending timeline blocks are synchronized.
// Repeated calls are idempotent because git_sha is the durable identity.
func ConsumeGitCommitEvents(ctx context.Context, r Repo, store *timeline.Store) (int, error) {
	if store == nil {
		return 0, fmt.Errorf("timeline store is required")
	}
	events, err := ReadGitCommitEvents(r)
	if err != nil {
		return 0, err
	}
	consumed := 0
	for _, event := range events {
		if event.SHA == "" {
			continue
		}
		existing, err := store.DB.NodeByGitSHA(event.SHA)
		if err != nil {
			return consumed, err
		}
		if existing.GitSHA != "" {
			continue
		}

		manifestRef, manifestRefs, err := CaptureGitCommitManifest(ctx, r, store, event.SHA)
		if err != nil {
			return consumed, fmt.Errorf("capture Git commit %s: %w", event.SHA, err)
		}
		author, message, err := gitCommitAuthorAndSubject(r.Root, event.SHA)
		if err != nil {
			return consumed, fmt.Errorf("read Git commit %s: %w", event.SHA, err)
		}
		branch := strings.TrimSpace(event.Branch)
		if branch == "" {
			branch = r.Config.DefaultBranch
		}
		if branch == "" {
			branch = DefaultBranch
		}
		seq, err := store.LastNodeSeq(branch)
		if err != nil {
			return consumed, err
		}
		parentID := ""
		if event.ParentSHA != "" {
			parent, err := store.DB.NodeByGitSHA(event.ParentSHA)
			if err != nil {
				return consumed, err
			}
			if parent.GitSHA != "" {
				parentID = parent.CommitID
			}
		}
		node := timeline.NodeMeta{
			CommitID:      gitTimelineNodeID(event.SHA),
			ParentID:      parentID,
			Branch:        branch,
			Seq:           seq + 1,
			Author:        author,
			TimestampMs:   uint64(event.TimeMs),
			Message:       message,
			GitSHA:        event.SHA,
			GitParentSHA:  event.ParentSHA,
			ManifestOID:   manifestRef.ObjectID,
			FormatVersion: gitTimelineFormatVersion,
		}
		if err := store.AppendNode(ctx, node); err != nil {
			return consumed, err
		}
		blockID := "node-" + node.CommitID
		for _, ref := range manifestRefs {
			if err := store.DB.RecordObject(ref, blockID); err != nil {
				return consumed, err
			}
		}
		if _, err := store.FlushNode(ctx, node, nil, manifestRefs); err != nil {
			return consumed, err
		}
		if err := store.UpdateRef(ctx, "git/"+branch, node.CommitID); err != nil {
			return consumed, err
		}
		consumed++
	}
	return consumed, nil
}

func gitTimelineNodeID(sha string) string { return "git:" + sha }

func gitCommitAuthorAndSubject(root, sha string) (author, subject string, err error) {
	out, err := gitOutput(root, "show", "-s", "--format=%an%x09%s", sha)
	if err != nil {
		return "", "", err
	}
	parts := strings.SplitN(out, "\t", 2)
	if len(parts) == 1 {
		return parts[0], "", nil
	}
	return parts[0], parts[1], nil
}
