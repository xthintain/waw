package bdynd

import (
	"context"
	"strings"
	"testing"
)

func TestGitManifestRejectsOversizedBlobBeforeAllocating(t *testing.T) {
	root := t.TempDir()
	runGit(t, root, "init", "--initial-branch=main")
	runGit(t, root, "config", "user.name", "Test User")
	runGit(t, root, "config", "user.email", "test@example.com")
	writeGitFileAndCommit(t, root, "big.txt", "0123456789abcdef", "big")
	sha := strings.TrimSpace(mustGitOutput(t, root, "rev-parse", "HEAD"))
	r, err := Init(root, InitOptions{})
	if err != nil {
		t.Fatal(err)
	}
	store := newGitTimelineStore(t, r)

	old := maxGitBlobBytes
	maxGitBlobBytes = 4
	defer func() { maxGitBlobBytes = old }()

	if _, _, err := CaptureGitCommitManifest(context.Background(), r, store, sha); err == nil || !strings.Contains(err.Error(), "too large") {
		t.Fatalf("expected too-large error, got %v", err)
	}
}
