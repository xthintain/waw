package bdynd

import (
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"runtime"
	"sort"
	"strings"
)

const (
	KindBlob = "blob"
	KindLFS  = "lfs"
)

type Index struct {
	Entries map[string]IndexEntry `json:"entries"`
}

type IndexEntry struct {
	Path   string `json:"path"`
	Kind   string `json:"kind"`
	OID    string `json:"oid,omitempty"`
	LFSOID string `json:"lfs_oid,omitempty"`
	Size   int64  `json:"size"`
}

func LoadIndex(r Repo) (Index, error) {
	data, err := readRepoMetadata(r, "index.json")
	if os.IsNotExist(err) {
		return Index{Entries: map[string]IndexEntry{}}, nil
	}
	if err != nil {
		return Index{}, err
	}
	var idx Index
	if err := json.Unmarshal(data, &idx); err != nil {
		return Index{}, err
	}
	if idx.Entries == nil {
		idx.Entries = map[string]IndexEntry{}
	}
	return idx, nil
}

func SaveIndex(r Repo, idx Index) error {
	if idx.Entries == nil {
		idx.Entries = map[string]IndexEntry{}
	}
	return writeJSON(r, "index.json", idx)
}

func Add(r Repo, paths []string) error {
	if len(paths) == 0 {
		return fmt.Errorf("add requires at least one path")
	}
	idx, err := LoadIndex(r)
	if err != nil {
		return err
	}
	ignore, err := LoadIgnore(r)
	if err != nil {
		return err
	}
	for _, p := range paths {
		if err := addPath(r, idx, p, ignore); err != nil {
			return err
		}
	}
	return SaveIndex(r, idx)
}

func ApplyIgnore(r Repo) ([]string, error) {
	idx, err := LoadIndex(r)
	if err != nil {
		return nil, err
	}
	ignore, err := LoadIgnore(r)
	if err != nil {
		return nil, err
	}
	var removed []string
	for path, entry := range idx.Entries {
		if ignore.Ignored(path, entry.Kind != KindBlob && entry.Kind != KindLFS) {
			removed = append(removed, path)
			delete(idx.Entries, path)
		}
	}
	sort.Strings(removed)
	if len(removed) == 0 {
		return removed, nil
	}
	return removed, SaveIndex(r, idx)
}

// resolveWorktreeAddPath validates a user-supplied path for `add` and returns
// its absolute and slash-normalized root-relative forms. Traversal, absolute
// paths, drive-qualified paths and symlinked parents are rejected; "." means
// the whole worktree root.
func resolveWorktreeAddPath(root, p string) (abs, rel string, isRoot bool, err error) {
	if p == "" || strings.ContainsRune(p, 0) {
		return "", "", false, fmt.Errorf("invalid path %q", p)
	}
	slash := strings.ReplaceAll(p, "\\", "/")
	if strings.HasPrefix(slash, "/") || filepath.IsAbs(filepath.FromSlash(slash)) || filepath.VolumeName(filepath.FromSlash(slash)) != "" || (len(slash) >= 2 && slash[1] == ':') {
		return "", "", false, fmt.Errorf("path %q escapes project root", p)
	}
	clean := filepath.ToSlash(filepath.Clean(filepath.FromSlash(slash)))
	if clean == ".." || strings.HasPrefix(clean, "../") {
		return "", "", false, fmt.Errorf("path %q escapes project root", p)
	}
	if clean == "." {
		return root, "", true, nil
	}
	if err := validateSnapshotPath(runtime.GOOS, clean); err != nil {
		return "", "", false, fmt.Errorf("invalid path %q: %w", p, err)
	}
	parentRel := ""
	if idx := strings.LastIndex(clean, "/"); idx >= 0 {
		parentRel = clean[:idx]
	}
	if parentRel != "" {
		if err := EnsureNoSymlinkComponents(root, parentRel); err != nil {
			return "", "", false, err
		}
	}
	abs = filepath.Join(root, filepath.FromSlash(clean))
	relCheck, err := filepath.Rel(root, abs)
	if err != nil || relCheck == ".." || strings.HasPrefix(relCheck, ".."+string(os.PathSeparator)) || filepath.IsAbs(relCheck) {
		return "", "", false, fmt.Errorf("path %q escapes project root", p)
	}
	return abs, clean, false, nil
}

func addPath(r Repo, idx Index, p string, ignore IgnoreMatcher) error {
	abs, rel, isRoot, err := resolveWorktreeAddPath(r.Root, p)
	if err != nil {
		return err
	}
	if isRoot {
		return walkAddDir(r, idx, r.Root, ignore)
	}
	info, err := os.Lstat(abs)
	if err != nil {
		return err
	}
	if info.Mode()&os.ModeSymlink != 0 {
		return nil
	}
	if ignore.Ignored(filepath.FromSlash(rel), info.IsDir()) {
		return nil
	}
	if info.IsDir() {
		return walkAddDir(r, idx, abs, ignore)
	}
	return addFile(r, idx, abs, ignore)
}

func walkAddDir(r Repo, idx Index, dirAbs string, ignore IgnoreMatcher) error {
	return filepath.WalkDir(dirAbs, func(path string, d os.DirEntry, err error) error {
		if err != nil {
			return err
		}
		if d.Type()&os.ModeSymlink != 0 {
			return nil
		}
		rel, err := filepath.Rel(r.Root, path)
		if err != nil {
			return err
		}
		relSlash := cleanWorktreePath(rel)
		if relSlash == "" {
			return nil
		}
		if relSlash == ".." || strings.HasPrefix(relSlash, "../") {
			return fmt.Errorf("path %q escapes project root", path)
		}
		if d.IsDir() {
			if ignore.Ignored(filepath.FromSlash(relSlash), true) {
				return filepath.SkipDir
			}
			return nil
		}
		return addFile(r, idx, path, ignore)
	})
}

func addFile(r Repo, idx Index, abs string, ignore IgnoreMatcher) error {
	rel, err := filepath.Rel(r.Root, abs)
	if err != nil {
		return err
	}
	rel = cleanWorktreePath(rel)
	if rel == "" || rel == ".." || strings.HasPrefix(rel, "../") {
		if rel == "" {
			return nil
		}
		return fmt.Errorf("path %q escapes project root", abs)
	}
	if ignore.Ignored(filepath.FromSlash(rel), false) {
		return nil
	}
	st, err := os.Lstat(abs)
	if err != nil {
		return err
	}
	// A symlink is never indexed: Lstat on the leaf catches a dangling link,
	// and skipping before any Stat/ReadFile prevents following it into blobs
	// or LFS objects outside the worktree.
	if st.Mode()&os.ModeSymlink != 0 {
		return nil
	}
	if !st.Mode().IsRegular() {
		return nil
	}
	data, err := ReadFileNoFollow(r.Root, rel)
	if err != nil {
		return err
	}
	isLFS, err := MatchesLFSPattern(r, rel)
	if err != nil {
		return err
	}
	if isLFS {
		p, err := StoreLFSFile(r, abs)
		if err != nil {
			return err
		}
		idx.Entries[rel] = IndexEntry{Path: rel, Kind: KindLFS, LFSOID: p.OID, Size: p.Size}
		return nil
	}
	oid, err := WriteBlob(r, data)
	if err != nil {
		return err
	}
	idx.Entries[rel] = IndexEntry{Path: rel, Kind: KindBlob, OID: oid, Size: int64(len(data))}
	return nil
}

func (r Repo) IndexPath() string {
	return filepath.Join(r.Dir, "index.json")
}

func cleanWorktreePath(p string) string {
	p = filepath.ToSlash(filepath.Clean(p))
	p = strings.TrimPrefix(p, "./")
	if p == "." {
		return ""
	}
	return p
}

func sortedIndexEntries(idx Index) []IndexEntry {
	paths := make([]string, 0, len(idx.Entries))
	for path := range idx.Entries {
		paths = append(paths, path)
	}
	sort.Strings(paths)
	out := make([]IndexEntry, 0, len(paths))
	for _, path := range paths {
		out = append(out, idx.Entries[path])
	}
	return out
}
