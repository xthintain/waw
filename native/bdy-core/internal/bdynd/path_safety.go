package bdynd

import (
	"fmt"
	"os"
	"path/filepath"
	"runtime"
	"strings"
)

// ValidateRestorePath validates rel as a project-relative path that may be
// materialized into (or removed from) the working tree. It rejects absolute
// paths, traversal, Windows-unsafe names, protected repository metadata
// (.git / .bdynd) and anything hidden by the ignore matcher. The returned path
// is slash-normalized and cleaned so every caller joins the same location.
func ValidateRestorePath(goos, rel string, ignore IgnoreMatcher) (string, error) {
	clean, err := normalizeRestoreRelPath(goos, rel)
	if err != nil {
		return "", err
	}
	if protectedRestorePath(clean) {
		return "", fmt.Errorf("protected path %q", rel)
	}
	if ignore.Ignored(clean, false) {
		return "", fmt.Errorf("ignored path %q", rel)
	}
	return clean, nil
}

// ValidateRestorePathForHost applies ValidateRestorePath with the host OS
// rules.
func ValidateRestorePathForHost(rel string, ignore IgnoreMatcher) (string, error) {
	return ValidateRestorePath(runtime.GOOS, rel, ignore)
}

func normalizeRestoreRelPath(goos, rel string) (string, error) {
	if err := validateSnapshotPath(goos, rel); err != nil {
		return "", err
	}
	slash := strings.ReplaceAll(rel, "\\", "/")
	clean := filepath.ToSlash(filepath.Clean(filepath.FromSlash(slash)))
	if clean == "." || clean == ".." || strings.HasPrefix(clean, "../") {
		return "", fmt.Errorf("path escapes project root")
	}
	return clean, nil
}

// protectedRestorePath rejects repository metadata directories anywhere in
// the path. Comparison is ASCII case-insensitive so a case-insensitive
// filesystem cannot alias `.GIT` onto `.git`.
func protectedRestorePath(rel string) bool {
	for _, segment := range strings.Split(rel, "/") {
		switch strings.ToLower(segment) {
		case ".git", ".bdynd":
			return true
		}
	}
	return false
}

// EnsureNoSymlinkComponents verifies that rel stays inside root and that no
// existing path component (including the destination itself) is a symbolic
// link. Missing trailing components are allowed because callers create them
// after this check.
func EnsureNoSymlinkComponents(root, rel string) error {
	clean, err := normalizeRestoreRelPath(runtime.GOOS, rel)
	if err != nil {
		return err
	}
	current := root
	parts := strings.Split(clean, "/")
	for i, part := range parts {
		if part == "" || part == "." {
			continue
		}
		current = filepath.Join(current, part)
		info, err := os.Lstat(current)
		if os.IsNotExist(err) {
			return nil
		}
		if err != nil {
			return err
		}
		if info.Mode()&os.ModeSymlink != 0 {
			return fmt.Errorf("path %q traverses symbolic link", rel)
		}
		if i < len(parts)-1 && !info.IsDir() {
			return fmt.Errorf("path %q has a non-directory parent", rel)
		}
	}
	return nil
}

// ReadFileNoFollow reads root/rel after verifying rel is safe and no component
// is a symlink. It also refuses non-regular files.
func ReadFileNoFollow(root, rel string) ([]byte, error) {
	if err := EnsureNoSymlinkComponents(root, rel); err != nil {
		return nil, err
	}
	dest := filepath.Join(root, filepath.FromSlash(rel))
	info, err := os.Lstat(dest)
	if err != nil {
		return nil, err
	}
	if info.Mode()&os.ModeSymlink != 0 {
		return nil, fmt.Errorf("refusing to read symbolic link %q", rel)
	}
	if !info.Mode().IsRegular() {
		return nil, fmt.Errorf("refusing to read non-regular file %q", rel)
	}
	return os.ReadFile(dest)
}

// WriteFileNoFollow writes data to root/rel atomically. It verifies no path
// component is a symlink before and after creating parent directories, writes
// a uniquely named sibling temp file, refuses a symlink destination, and
// renames the temp file into place so an existing symlink is never followed.
func WriteFileNoFollow(root, rel string, data []byte, mode os.FileMode) error {
	if err := EnsureNoSymlinkComponents(root, rel); err != nil {
		return err
	}
	dest := filepath.Join(root, filepath.FromSlash(rel))
	dir := filepath.Dir(dest)
	if err := os.MkdirAll(dir, 0o755); err != nil {
		return err
	}
	if err := EnsureNoSymlinkComponents(root, rel); err != nil {
		return err
	}
	if info, err := os.Lstat(dest); err == nil {
		if info.Mode()&os.ModeSymlink != 0 {
			return fmt.Errorf("refusing to overwrite symbolic link %q", rel)
		}
		if info.IsDir() {
			return fmt.Errorf("refusing to overwrite directory %q", rel)
		}
	} else if !os.IsNotExist(err) {
		return err
	}
	tmp, err := os.CreateTemp(dir, ".bdynd-write-*")
	if err != nil {
		return err
	}
	tmpName := tmp.Name()
	cleanup := func() {
		_ = tmp.Close()
		_ = os.Remove(tmpName)
	}
	if _, err := tmp.Write(data); err != nil {
		cleanup()
		return err
	}
	if err := tmp.Chmod(mode); err != nil {
		cleanup()
		return err
	}
	if err := tmp.Close(); err != nil {
		_ = os.Remove(tmpName)
		return err
	}
	if err := os.Rename(tmpName, dest); err != nil {
		_ = os.Remove(tmpName)
		return err
	}
	return nil
}

// RemoveFileNoFollow removes root/rel after verifying no component is a
// symlink. Missing files are ignored.
func RemoveFileNoFollow(root, rel string) error {
	if err := EnsureNoSymlinkComponents(root, rel); err != nil {
		return err
	}
	dest := filepath.Join(root, filepath.FromSlash(rel))
	if err := os.Remove(dest); err != nil && !os.IsNotExist(err) {
		return err
	}
	return nil
}

// pathWithin reports whether target is lexically inside base (or equal).
func pathWithin(base, target string) bool {
	rel, err := filepath.Rel(base, target)
	if err != nil {
		return false
	}
	return rel == "." || (rel != ".." && !strings.HasPrefix(rel, ".."+string(os.PathSeparator)) && !filepath.IsAbs(rel))
}

// repoMetadataRelPath maps a repository-relative metadata path (relative to
// .bdynd) to a root-relative slash path validated by normalizeRestoreRelPath.
// It rejects traversal, absolute paths, backslashes and symlinked parents.
func repoMetadataRelPath(r Repo, rel string) (string, error) {
	if rel == "" || strings.ContainsRune(rel, 0) || strings.Contains(rel, "\\") {
		return "", fmt.Errorf("invalid repository metadata path %q", rel)
	}
	if strings.HasPrefix(rel, "/") || filepath.IsAbs(rel) || filepath.VolumeName(rel) != "" {
		return "", fmt.Errorf("invalid repository metadata path %q", rel)
	}
	clean := filepath.ToSlash(filepath.Clean(filepath.FromSlash(rel)))
	if clean == "." || clean == ".." || strings.HasPrefix(clean, "../") {
		return "", fmt.Errorf("invalid repository metadata path %q", rel)
	}
	dirRel, err := filepath.Rel(r.Root, r.Dir)
	if err != nil {
		return "", err
	}
	dirSlash := filepath.ToSlash(dirRel)
	if dirSlash == "." {
		dirSlash = ""
	} else if dirSlash == ".." || strings.HasPrefix(dirSlash, "../") || filepath.IsAbs(dirRel) {
		return "", fmt.Errorf("repository metadata dir escapes root")
	}
	full := clean
	if dirSlash != "" {
		full = dirSlash + "/" + clean
	}
	return normalizeRestoreRelPath(runtime.GOOS, full)
}

// readRepoMetadata reads a .bdynd metadata file without following symlinks.
func readRepoMetadata(r Repo, rel string) ([]byte, error) {
	full, err := repoMetadataRelPath(r, rel)
	if err != nil {
		return nil, err
	}
	return ReadFileNoFollow(r.Root, full)
}

func readRepoMetadataOptional(r Repo, rel string) ([]byte, error) {
	data, err := readRepoMetadata(r, rel)
	if os.IsNotExist(err) {
		return nil, nil
	}
	return data, err
}

// writeRepoMetadata writes a .bdynd metadata file atomically without following
// symlinks (including dangling destination symlinks).
func writeRepoMetadata(r Repo, rel string, data []byte, mode os.FileMode) error {
	full, err := repoMetadataRelPath(r, rel)
	if err != nil {
		return err
	}
	return WriteFileNoFollow(r.Root, full, data, mode)
}
