package bdynd

import (
	"context"
	"fmt"
	"strings"

	"baiduyunStorage/internal/bdynd/timeline"
)

const gitTimelineFormatVersion uint64 = 1

// ConsumeGitCommitEvents converts hook-recorded real Git commits into local
// pointer nodes. File manifests are not captured here; backupOnce owns files.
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
		author, subject, err := gitCommitAuthorAndSubject(r.Root, event.SHA)
		if err != nil {
			author, subject = "", event.SHA
		}
		created, err := appendGitPointerNode(ctx, r, store, &gitRev{
			SHA:     event.SHA,
			Parents: nonEmpty(event.ParentSHA),
			Branch:  strings.TrimSpace(event.Branch),
			Author:  author,
			Subject: subject,
			TimeMs:  event.TimeMs,
		})
		if err != nil {
			return consumed, err
		}
		if created {
			consumed++
		}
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

func nonEmpty(v string) []string {
	v = strings.TrimSpace(v)
	if v == "" {
		return nil
	}
	return []string{v}
}
