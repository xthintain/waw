package bdynd

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"path/filepath"
	"sort"
	"strconv"
	"strings"

	"baiduyunStorage/internal/bdynd/timeline"
)

// maxGitBlobBytes bounds a single `git cat-file --batch` object allocation so
// malformed or hostile output cannot trigger an unbounded make([]byte, size).
// It is a variable so tests can lower the limit without creating huge blobs.
var maxGitBlobBytes int64 = 256 << 20

type gitTreeBlob struct {
	path    string
	blobOID string
	mode    uint32
}

// CaptureGitCommitManifest materializes the exact filtered file tree recorded
// by sha into timeline content objects. It never reads the current worktree,
// so delayed hook event consumption cannot accidentally snapshot later edits.
func CaptureGitCommitManifest(ctx context.Context, r Repo, store *timeline.Store, sha string) (timeline.ObjectRef, []timeline.ObjectRef, error) {
	if store == nil || sha == "" {
		return timeline.ObjectRef{}, nil, fmt.Errorf("timeline store and git sha are required")
	}
	if !validGitSHA(sha) {
		return timeline.ObjectRef{}, nil, fmt.Errorf("invalid git sha %q", sha)
	}
	ignore, err := LoadIgnore(r)
	if err != nil {
		return timeline.ObjectRef{}, nil, err
	}
	listing, err := gitBytes(r.Root, "ls-tree", "-r", "-z", "--full-tree", sha)
	if err != nil {
		return timeline.ObjectRef{}, nil, err
	}
	blobs := make([]gitTreeBlob, 0)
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
		mode, err := parseGitMode(fields[0])
		if err != nil {
			return timeline.ObjectRef{}, nil, err
		}
		blobs = append(blobs, gitTreeBlob{path: path, blobOID: fields[2], mode: mode})
	}

	manifest := SnapshotManifest{Version: 1, Files: make([]SnapshotFileEntry, 0, len(blobs))}
	refs := make([]timeline.ObjectRef, 0, len(blobs)+1)
	if len(blobs) > 0 {
		// Deduplicate git blob OIDs before invoking git cat-file --batch so
		// identical files in the same commit are read and hashed once.
		uniqueOIDs := make([]string, 0, len(blobs))
		seenOIDs := make(map[string]struct{}, len(blobs))
		for _, b := range blobs {
			if _, ok := seenOIDs[b.blobOID]; ok {
				continue
			}
			seenOIDs[b.blobOID] = struct{}{}
			uniqueOIDs = append(uniqueOIDs, b.blobOID)
		}
		refByBlob, err := storeGitBlobsBatch(ctx, r.Root, store, uniqueOIDs)
		if err != nil {
			return timeline.ObjectRef{}, nil, fmt.Errorf("read blobs at %s: %w", sha, err)
		}
		for _, b := range blobs {
			ref, ok := refByBlob[b.blobOID]
			if !ok {
				return timeline.ObjectRef{}, nil, fmt.Errorf("missing blob %s for %s at %s", b.blobOID, b.path, sha)
			}
			manifest.Files = append(manifest.Files, SnapshotFileEntry{
				Path: b.path, OID: ref.ObjectID, SHA256: ref.SHA256, Size: int64(ref.Size), Mode: b.mode,
			})
			refs = append(refs, ref)
		}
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

// storeGitBlobsBatch reads all requested git blob OIDs via a single
// `git cat-file --batch` subprocess and stores each payload into timeline
// content storage.
func storeGitBlobsBatch(ctx context.Context, root string, store *timeline.Store, blobOIDs []string) (map[string]timeline.ObjectRef, error) {
	if ctx == nil {
		ctx = context.Background()
	}
	cmd := GitCommandContext(ctx, root, "cat-file", "--batch")
	cmd.Dir = root
	var input bytes.Buffer
	for _, oid := range blobOIDs {
		input.WriteString(oid)
		input.WriteByte('\n')
	}
	cmd.Stdin = &input
	stdout, err := cmd.StdoutPipe()
	if err != nil {
		return nil, err
	}
	var stderr bytes.Buffer
	cmd.Stderr = &stderr
	if err := cmd.Start(); err != nil {
		return nil, err
	}

	reader := bufio.NewReaderSize(stdout, 64*1024)
	out := make(map[string]timeline.ObjectRef, len(blobOIDs))
	var parseErr error
	for _, wanted := range blobOIDs {
		header, err := reader.ReadString('\n')
		if err != nil {
			parseErr = fmt.Errorf("cat-file header for %s: %w", wanted, err)
			break
		}
		header = strings.TrimRight(header, "\r\n")
		parts := strings.Fields(header)
		if len(parts) < 3 || parts[1] == "missing" {
			parseErr = fmt.Errorf("cat-file missing or malformed entry for %s: %q", wanted, header)
			break
		}
		size, err := strconv.ParseInt(parts[2], 10, 64)
		if err != nil || size < 0 {
			parseErr = fmt.Errorf("cat-file invalid size for %s: %q", wanted, header)
			break
		}
		if maxGitBlobBytes > 0 && size > maxGitBlobBytes {
			parseErr = fmt.Errorf("cat-file object %s too large: %d bytes exceeds limit %d", wanted, size, maxGitBlobBytes)
			break
		}
		data := make([]byte, size)
		if _, err := io.ReadFull(reader, data); err != nil {
			parseErr = fmt.Errorf("cat-file body for %s: %w", wanted, err)
			break
		}
		// git cat-file --batch appends a single LF after each object payload.
		if lf, err := reader.ReadByte(); err != nil || lf != '\n' {
			parseErr = fmt.Errorf("cat-file trailing newline for %s: %v", wanted, err)
			break
		}
		ref, err := store.WriteContentObject(data, "")
		if err != nil {
			parseErr = err
			break
		}
		out[wanted] = ref
	}
	waitErr := cmd.Wait()
	if parseErr != nil {
		return nil, parseErr
	}
	if waitErr != nil {
		if msg := strings.TrimSpace(stderr.String()); msg != "" {
			return nil, fmt.Errorf("%w: %s", waitErr, msg)
		}
		return nil, waitErr
	}
	return out, nil
}

func gitBytes(root string, args ...string) ([]byte, error) {
	return GitCommand(root, args...).Output()
}

func parseGitMode(raw string) (uint32, error) {
	var mode uint32
	if _, err := fmt.Sscanf(raw, "%o", &mode); err != nil {
		return 0, err
	}
	return mode & 0o777, nil
}
