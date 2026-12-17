package bdynd

import (
	"context"
	"fmt"
	"strings"

	"baiduyunStorage/internal/bdynd/timeline"
)

const gitTimelineFormatVersion uint64 = 1

// ConsumeGitCommitEvents converts hook-recorded real Git commits into local
// pointer nodes and returns the pointer node for every event it read. File
// manifests are not captured here; backupOnce owns files.
//
// The queue is append-only, so consumption resumes from the stored byte
// offset: each handled event advances it, and an error leaves it before the
// event that failed, to be retried on the next call.
func ConsumeGitCommitEvents(ctx context.Context, r Repo, store *timeline.Store) ([]timeline.NodeMeta, error) {
	if store == nil {
		return nil, fmt.Errorf("timeline store is required")
	}
	offset := readGitEventsOffset(r)
	lines, start, err := readGitCommitEventLinesFrom(r, offset)
	if err != nil {
		return nil, err
	}
	if start != offset {
		if err := writeGitEventsOffset(r, start); err != nil {
			return nil, err
		}
	}
	nodes := make([]timeline.NodeMeta, 0, len(lines))
	for _, line := range lines {
		event := line.event
		if event.SHA == "" {
			if err := writeGitEventsOffset(r, line.end); err != nil {
				return nodes, err
			}
			continue
		}
		author, subject, err := gitCommitAuthorAndSubject(r.Root, event.SHA)
		if err != nil {
			author, subject = "", event.SHA
		}
		_, err = appendGitPointerNode(ctx, r, store, &gitRev{
			SHA:     event.SHA,
			Parents: event.ParentSHAs(),
			Branch:  strings.TrimSpace(event.Branch),
			Author:  author,
			Subject: subject,
			TimeMs:  event.TimeMs,
		})
		if err != nil {
			return nodes, err
		}
		if node, err := store.DB.GitNodeByGitSHA(event.SHA); err == nil && node.GitSHA != "" {
			nodes = append(nodes, node)
		}
		if err := writeGitEventsOffset(r, line.end); err != nil {
			return nodes, err
		}
	}
	return nodes, nil
}

func gitTimelineNodeID(sha string) string { return "git:" + sha }

func gitCommitAuthorAndSubject(root, sha string) (author, subject string, err error) {
	if !validGitSHA(sha) {
		return "", "", fmt.Errorf("invalid git sha %q", sha)
	}
	out, err := gitOutput(root, "show", "-s", "--format=%an%x09%s", sha, "--")
	if err != nil {
		return "", "", err
	}
	parts := strings.SplitN(out, "\t", 2)
	if len(parts) == 1 {
		return parts[0], "", nil
	}
	return parts[0], parts[1], nil
}
