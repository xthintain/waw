package bdynd

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
	"runtime"
	"sort"
	"strings"

	"baiduyunStorage/internal/bdynd/timeline"
)

// SnapshotManifest is the self-contained, dependency-filtered project state
// attached to a timeline node. Object IDs name timeline content objects, not
// legacy .bdynd object paths, so they can be restored after a fresh download.
type SnapshotManifest struct {
	Version int                 `json:"version"`
	Files   []SnapshotFileEntry `json:"files"`
}

type SnapshotFileEntry struct {
	Path   string `json:"path"`
	OID    string `json:"oid"`
	SHA256 string `json:"sha256"`
	Size   int64  `json:"size"`
	Mode   uint32 `json:"mode"`
}

// CaptureWorkingTreeManifest copies the filtered, regular-file project state
// into timeline content storage and returns the manifest object and every
// object that must be sent to the remote before this node is recoverable.
func CaptureWorkingTreeManifest(r Repo, store *timeline.Store) (timeline.ObjectRef, []timeline.ObjectRef, error) {
	if store == nil {
		return timeline.ObjectRef{}, nil, fmt.Errorf("timeline store is required")
	}
	ignore, err := LoadIgnore(r)
	if err != nil {
		return timeline.ObjectRef{}, nil, err
	}
	manifest := SnapshotManifest{Version: 1}
	refs := make([]timeline.ObjectRef, 0)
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
		data, err := os.ReadFile(path)
		if err != nil {
			return err
		}
		ref, err := store.WriteContentObject(data, "")
		if err != nil {
			return err
		}
		info, err := d.Info()
		if err != nil {
			return err
		}
		manifest.Files = append(manifest.Files, SnapshotFileEntry{
			Path: rel, OID: ref.ObjectID, SHA256: ref.SHA256, Size: int64(len(data)), Mode: uint32(info.Mode().Perm()),
		})
		refs = append(refs, ref)
		return nil
	})
	if err != nil {
		return timeline.ObjectRef{}, nil, err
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

func ReadSnapshotManifest(store *timeline.Store, oid string) (SnapshotManifest, error) {
	data, err := store.ReadContentObject(oid)
	if err != nil {
		return SnapshotManifest{}, err
	}
	var manifest SnapshotManifest
	if err := json.Unmarshal(data, &manifest); err != nil {
		return SnapshotManifest{}, err
	}
	if manifest.Version != 1 {
		return SnapshotManifest{}, fmt.Errorf("unsupported snapshot manifest version %d", manifest.Version)
	}
	seen := make(map[string]struct{}, len(manifest.Files))
	for i := range manifest.Files {
		entry := &manifest.Files[i]
		clean, err := ValidateRestorePath(runtime.GOOS, entry.Path, IgnoreMatcher{})
		if err != nil {
			return SnapshotManifest{}, fmt.Errorf("unsafe snapshot path %q: %w", entry.Path, err)
		}
		entry.Path = clean
		if entry.OID == "" || entry.SHA256 == "" || entry.Size < 0 {
			return SnapshotManifest{}, fmt.Errorf("invalid snapshot entry %q", entry.Path)
		}
		// Windows paths are case-insensitive, so `a.txt` and `A.txt` are the
		// same file and restoring both would silently drop one.
		key := snapshotPathKey(runtime.GOOS, entry.Path)
		if _, exists := seen[key]; exists {
			return SnapshotManifest{}, fmt.Errorf("duplicate snapshot path %q", entry.Path)
		}
		seen[key] = struct{}{}
	}
	return manifest, nil
}

// RestoreWorkingTreeManifest downloads any missing content objects, verifies
// every file into a sibling staging directory, then applies the complete
// filtered project state. Existing affected files are moved to a backup first;
// an apply failure rolls them back before returning an error. Git/.bdynd and
// dependency/runtime paths remain untouched by the same IgnoreMatcher used at
// capture time.
func RestoreWorkingTreeManifest(ctx context.Context, r Repo, store *timeline.Store, manifestOID string) error {
	if store == nil || manifestOID == "" {
		return fmt.Errorf("timeline store and manifest oid are required")
	}
	if _, err := store.EnsureContentObject(ctx, manifestOID); err != nil {
		return fmt.Errorf("download manifest: %w", err)
	}
	manifest, err := ReadSnapshotManifest(store, manifestOID)
	if err != nil {
		return err
	}
	ignore, err := LoadIgnore(r)
	if err != nil {
		return err
	}
	for i := range manifest.Files {
		clean, err := ValidateRestorePathForHost(manifest.Files[i].Path, ignore)
		if err != nil {
			return fmt.Errorf("unsafe restore path %q: %w", manifest.Files[i].Path, err)
		}
		manifest.Files[i].Path = clean
	}
	stage, err := os.MkdirTemp(filepath.Dir(r.Root), ".bdynd-restore-stage-")
	if err != nil {
		return err
	}
	defer os.RemoveAll(stage)
	wanted := make(map[string]SnapshotFileEntry, len(manifest.Files))
	for _, entry := range manifest.Files {
		data, err := store.EnsureContentObject(ctx, entry.OID)
		if err != nil {
			return fmt.Errorf("download %s: %w", entry.Path, err)
		}
		sum := sha256.Sum256(data)
		if int64(len(data)) != entry.Size || hex.EncodeToString(sum[:]) != entry.SHA256 {
			return fmt.Errorf("snapshot object integrity mismatch for %s", entry.Path)
		}
		path := filepath.Join(stage, filepath.FromSlash(entry.Path))
		if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
			return err
		}
		if err := os.WriteFile(path, data, os.FileMode(entry.Mode)&0o777); err != nil {
			return err
		}
		wanted[entry.Path] = entry
	}
	current, err := snapshotRegularFiles(r.Root, ignore)
	if err != nil {
		return err
	}
	backup, err := os.MkdirTemp(filepath.Dir(r.Root), ".bdynd-restore-backup-")
	if err != nil {
		return err
	}
	defer os.RemoveAll(backup)
	moved := make([]string, 0, len(current))
	applied := make([]string, 0, len(manifest.Files))
	rollback := func() {
		for i := len(applied) - 1; i >= 0; i-- {
			_ = RemoveFileNoFollow(r.Root, applied[i])
		}
		for i := len(moved) - 1; i >= 0; i-- {
			rel := moved[i]
			if EnsureNoSymlinkComponents(r.Root, rel) != nil {
				continue
			}
			_ = os.Remove(filepath.Join(r.Root, filepath.FromSlash(rel)))
			_ = os.MkdirAll(filepath.Dir(filepath.Join(r.Root, filepath.FromSlash(rel))), 0o755)
			if EnsureNoSymlinkComponents(r.Root, rel) != nil {
				continue
			}
			_ = os.Rename(filepath.Join(backup, filepath.FromSlash(rel)), filepath.Join(r.Root, filepath.FromSlash(rel)))
		}
	}
	for rel := range current {
		if _, wantedHere := wanted[rel]; wantedHere {
			continue
		}
		if err := moveToBackup(r.Root, backup, rel); err != nil {
			rollback()
			return err
		}
		moved = append(moved, rel)
	}
	for _, entry := range manifest.Files {
		if _, exists := current[entry.Path]; exists {
			if err := moveToBackup(r.Root, backup, entry.Path); err != nil {
				rollback()
				return err
			}
			moved = append(moved, entry.Path)
		}
		if err := EnsureNoSymlinkComponents(r.Root, entry.Path); err != nil {
			rollback()
			return err
		}
		dest := filepath.Join(r.Root, filepath.FromSlash(entry.Path))
		if err := os.MkdirAll(filepath.Dir(dest), 0o755); err != nil {
			rollback()
			return err
		}
		if err := EnsureNoSymlinkComponents(r.Root, entry.Path); err != nil {
			rollback()
			return err
		}
		if err := os.Rename(filepath.Join(stage, filepath.FromSlash(entry.Path)), dest); err != nil {
			rollback()
			return err
		}
		applied = append(applied, entry.Path)
	}
	return nil
}

func safeSnapshotPath(path string) bool {
	return validateSnapshotPath(runtime.GOOS, path) == nil
}

// validateSnapshotPath explains why a manifest path cannot be restored.
//
// The Windows rules are evaluated from the goos argument rather than the host,
// so a manifest captured on POSIX is validated against what Windows can
// actually create (a failure must be a clear error, not a half-restored
// worktree), and tests can exercise both rule sets on any machine.
func validateSnapshotPath(goos, path string) error {
	if path == "" {
		return errors.New("empty path")
	}
	for _, r := range path {
		if r == 0 || r < 0x20 || r == 0x7f {
			return errors.New("contains a control character")
		}
	}
	slash := strings.ReplaceAll(path, "\\", "/")
	if strings.HasPrefix(slash, "/") || filepath.IsAbs(filepath.FromSlash(slash)) {
		return errors.New("absolute path")
	}
	clean := filepath.Clean(filepath.FromSlash(slash))
	if clean == "." || clean == ".." || strings.HasPrefix(clean, ".."+string(filepath.Separator)) {
		return errors.New("path escapes the project root")
	}
	if goos != "windows" {
		return nil
	}
	if len(slash) >= 2 && slash[1] == ':' {
		return errors.New("drive-qualified path")
	}
	if strings.ContainsAny(slash, `<>:"|?*`) {
		return errors.New("contains a character Windows forbids")
	}
	for _, segment := range strings.Split(slash, "/") {
		if segment == "" {
			continue
		}
		if strings.HasSuffix(segment, ".") || strings.HasSuffix(segment, " ") {
			return fmt.Errorf("segment %q ends with a dot or space", segment)
		}
		base := segment
		if dot := strings.IndexByte(base, '.'); dot >= 0 {
			base = base[:dot]
		}
		switch strings.ToUpper(base) {
		case "CON", "PRN", "AUX", "NUL",
			"COM1", "COM2", "COM3", "COM4", "COM5", "COM6", "COM7", "COM8", "COM9",
			"LPT1", "LPT2", "LPT3", "LPT4", "LPT5", "LPT6", "LPT7", "LPT8", "LPT9":
			return fmt.Errorf("segment %q is a reserved device name", segment)
		}
	}
	return nil
}

// snapshotPathKey is the identity of a restored path on the target host.
func snapshotPathKey(goos, path string) string {
	key := strings.ReplaceAll(path, "\\", "/")
	if goos == "windows" {
		key = strings.ToLower(key)
	}
	return key
}

func snapshotRegularFiles(root string, ignore IgnoreMatcher) (map[string]struct{}, error) {
	out := map[string]struct{}{}
	err := filepath.WalkDir(root, func(path string, d fs.DirEntry, walkErr error) error {
		if walkErr != nil {
			return walkErr
		}
		rel, err := filepath.Rel(root, path)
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
		if !ignore.Ignored(rel, false) && d.Type().IsRegular() {
			out[rel] = struct{}{}
		}
		return nil
	})
	return out, err
}

func moveToBackup(root, backup, rel string) error {
	if err := EnsureNoSymlinkComponents(root, rel); err != nil {
		return err
	}
	src := filepath.Join(root, filepath.FromSlash(rel))
	dst := filepath.Join(backup, filepath.FromSlash(rel))
	if info, err := os.Lstat(src); err != nil {
		return err
	} else if info.Mode()&os.ModeSymlink != 0 {
		return fmt.Errorf("refusing to back up symbolic link %q", rel)
	}
	if err := os.MkdirAll(filepath.Dir(dst), 0o755); err != nil {
		return err
	}
	return os.Rename(src, dst)
}
