package timeline

import (
	"encoding/hex"
	"fmt"
	"os"
	"path/filepath"
	"strings"
)

// ValidateObjectID ensures oid is a canonical sha256 content object id
// (`sha256:` followed by 64 hexadecimal digits). It rejects path separators,
// dot segments, drive letters and every other character so an untrusted id can
// never escape the object store directory.
func ValidateObjectID(oid string) error {
	if !strings.HasPrefix(oid, "sha256:") {
		return fmt.Errorf("unsupported object id %q", oid)
	}
	hash := strings.TrimPrefix(oid, "sha256:")
	if len(hash) != 64 {
		return fmt.Errorf("invalid object id %q", oid)
	}
	if _, err := hex.DecodeString(hash); err != nil {
		return fmt.Errorf("invalid object id %q", oid)
	}
	return nil
}

// ValidateBlockID restricts block ids to a single safe filename namespace: no
// path separators, no dot-dot segment, no control bytes or NUL, and no volume
// prefix. Legacy callers encoded IDs with LocalFileName, but validation must
// happen before touching disk so a crafted id can never traverse directories.
func ValidateBlockID(id string) error {
	if id == "" || id == "." || id == ".." || strings.Contains(id, "..") {
		return fmt.Errorf("invalid block id %q", id)
	}
	if strings.ContainsAny(id, "/\\") || filepath.IsAbs(id) || filepath.VolumeName(id) != "" {
		return fmt.Errorf("invalid block id %q", id)
	}
	if len(id) >= 2 && id[1] == ':' {
		return fmt.Errorf("invalid block id %q", id)
	}
	for _, r := range id {
		if r == 0 || r < 0x20 || r == 0x7f {
			return fmt.Errorf("invalid block id %q", id)
		}
	}
	if filepath.Base(id) != id {
		return fmt.Errorf("invalid block id %q", id)
	}
	return nil
}

// ensureNoSymlinkComponents verifies target stays inside base and that no
// existing component from base down to target (including target itself) is a
// symbolic link. A symlinked base itself is rejected as well.
func ensureNoSymlinkComponents(base, target string) error {
	cleanBase := filepath.Clean(base)
	rel, err := filepath.Rel(cleanBase, filepath.Clean(target))
	if err != nil || rel == ".." || strings.HasPrefix(rel, ".."+string(os.PathSeparator)) || filepath.IsAbs(rel) {
		return fmt.Errorf("path %q escapes %q", target, base)
	}
	if info, err := os.Lstat(cleanBase); err == nil {
		if info.Mode()&os.ModeSymlink != 0 {
			return fmt.Errorf("base directory %q is a symbolic link", base)
		}
	} else if !os.IsNotExist(err) {
		return err
	}
	current := cleanBase
	for _, part := range strings.Split(filepath.ToSlash(rel), "/") {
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
			return fmt.Errorf("path %q traverses symbolic link", target)
		}
	}
	return nil
}

// writeObjectFileAtomic writes one content-addressed object without ever
// following a pre-existing symlink. It writes a unique temp file in the same
// directory and renames it into place.
func writeObjectFileAtomic(layout Layout, path string, data []byte, mode os.FileMode) error {
	if err := ensureNoSymlinkComponents(layout.Root, path); err != nil {
		return err
	}
	dir := filepath.Dir(path)
	if err := os.MkdirAll(dir, 0o755); err != nil {
		return err
	}
	if err := ensureNoSymlinkComponents(layout.Root, path); err != nil {
		return err
	}
	if info, err := os.Lstat(path); err == nil {
		if info.Mode()&os.ModeSymlink != 0 {
			return fmt.Errorf("refusing to overwrite symbolic link %q", path)
		}
		if info.IsDir() {
			return fmt.Errorf("object path %q is a directory", path)
		}
	} else if !os.IsNotExist(err) {
		return err
	}
	tmp, err := os.CreateTemp(dir, ".object-*")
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
	if err := os.Rename(tmpName, path); err != nil {
		_ = os.Remove(tmpName)
		return err
	}
	return nil
}

// readObjectFileNoFollow reads one object file after refusing symlinks and
// non-regular entries.
func readObjectFileNoFollow(layout Layout, path string) ([]byte, error) {
	if err := ensureNoSymlinkComponents(layout.Root, path); err != nil {
		return nil, err
	}
	info, err := os.Lstat(path)
	if err != nil {
		return nil, err
	}
	if info.Mode()&os.ModeSymlink != 0 {
		return nil, fmt.Errorf("refusing to read symbolic link %q", path)
	}
	if !info.Mode().IsRegular() {
		return nil, fmt.Errorf("refusing to read non-regular object %q", path)
	}
	return os.ReadFile(path)
}
