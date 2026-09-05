package bdynd

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"os/exec"
	"path/filepath"
	"sort"
	"strings"

	"baiduyunStorage/internal/bdynd/timeline"
)

// CaptureGitCommitManifest materializes the exact filtered file tree recorded
// by sha into timeline content objects. It never reads the current worktree,
// so delayed hook event consumption cannot accidentally snapshot later edits.
func CaptureGitCommitManifest(ctx context.Context, r Repo, store *timeline.Store, sha string) (timeline.ObjectRef, []timeline.ObjectRef, error) {
	if store == nil || sha == "" {
		return timeline.ObjectRef{}, nil, fmt.Errorf("timeline store and git sha are required")
	}
	ignore, err := LoadIgnore(r)
	if err != nil {
		return timeline.ObjectRef{}, nil, err
	}
	listing, err := gitBytes(r.Root, "ls-tree", "-r", "-z", "--full-tree", sha)
	if err != nil {
		return timeline.ObjectRef{}, nil, err
	}
	manifest := SnapshotManifest{Version: 1}
	refs := make([]timeline.ObjectRef, 0)
	for _, record := range strings.Split(string(listing), "\x00") {
		if record == "" {
			continue
		}
		metaPath := strings.SplitN(record, "\t", 2)
		if len(metaPath) != 2 {
			return timeline.ObjectRef{}, nil, fmt.Errorf("invalid git tree entry")
		}
		fields := strings.Fields(metaPath[0])
		if len(fields) != 3 || fields[1] != "blob" {
			continue
		}
		path := filepath.ToSlash(metaPath[1])
		if !safeSnapshotPath(path) || ignore.Ignored(path, false) {
			continue
		}
		data, err := gitBytes(r.Root, "show", sha+":"+path)
		if err != nil {
			return timeline.ObjectRef{}, nil, fmt.Errorf("read %s at %s: %w", path, sha, err)
		}
		ref, err := store.WriteContentObject(data, "")
		if err != nil {
			return timeline.ObjectRef{}, nil, err
		}
		mode, err := parseGitMode(fields[0])
		if err != nil {
			return timeline.ObjectRef{}, nil, err
		}
		sum := sha256.Sum256(data)
		manifest.Files = append(manifest.Files, SnapshotFileEntry{
			Path: path, OID: ref.ObjectID, SHA256: hex.EncodeToString(sum[:]), Size: int64(len(data)), Mode: mode,
		})
		refs = append(refs, ref)
	}
	sort.Slice(manifest.Files, func(i, j int) bool { return manifest.Files[i].Path < manifest.Files[j].Path })
	payload, err := json.Marshal(manifest)
	if err != nil {
		return timeline.ObjectRef{}, nil, err
	}
	manifestRef, err := store.WriteContentObject(payload, "")
	if err != nil {
		return timeline.ObjectRef{}, nil, err
	}
	return manifestRef, append(refs, manifestRef), nil
}

func gitBytes(root string, args ...string) ([]byte, error) {
	cmd := exec.Command("git", args...)
	cmd.Dir = root
	return cmd.Output()
}

func parseGitMode(raw string) (uint32, error) {
	var mode uint32
	if _, err := fmt.Sscanf(raw, "%o", &mode); err != nil {
		return 0, err
	}
	return mode & 0o777, nil
}

var _ = context.Background
