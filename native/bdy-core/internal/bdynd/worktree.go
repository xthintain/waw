package bdynd

import (
	"bytes"
	"fmt"
	"os"
	"path/filepath"
)

func CheckoutTree(r Repo, treeOID string) error {
	entries, err := ReadTree(r, treeOID)
	if err != nil {
		return err
	}
	ignore, err := LoadIgnore(r)
	if err != nil {
		return err
	}
	current, _ := LoadIndex(r)
	validatedEntries := make([]IndexEntry, 0, len(entries))
	next := map[string]IndexEntry{}
	for _, entry := range entries {
		clean, err := ValidateRestorePathForHost(entry.Path, ignore)
		if err != nil {
			return fmt.Errorf("unsafe tree entry %q: %w", entry.Path, err)
		}
		entry.Path = clean
		validatedEntries = append(validatedEntries, entry)
		next[clean] = entry
	}
	validatedCurrent := make([]IndexEntry, 0, len(current.Entries))
	for _, entry := range sortedIndexEntries(current) {
		clean, err := ValidateRestorePathForHost(entry.Path, ignore)
		if err != nil {
			return fmt.Errorf("unsafe index entry %q: %w", entry.Path, err)
		}
		entry.Path = clean
		validatedCurrent = append(validatedCurrent, entry)
	}
	for _, entry := range validatedCurrent {
		if _, ok := next[entry.Path]; ok {
			continue
		}
		if ignore.Ignored(entry.Path, false) {
			continue
		}
		if err := RemoveFileNoFollow(r.Root, entry.Path); err != nil {
			return err
		}
	}
	for _, entry := range validatedEntries {
		if entry.Kind != KindBlob {
			continue
		}
		if ignore.Ignored(entry.Path, false) {
			continue
		}
		data, err := ReadBlob(r, entry.OID)
		if err != nil {
			return err
		}
		if err := EnsureNoSymlinkComponents(r.Root, entry.Path); err != nil {
			return err
		}
		dest := filepath.Join(r.Root, filepath.FromSlash(entry.Path))
		if prev, err := os.ReadFile(dest); err == nil && bytes.Equal(prev, data) {
			continue
		}
		if err := WriteFileNoFollow(r.Root, entry.Path, data, 0o644); err != nil {
			return err
		}
	}
	return nil
}

// LooksLikeWawMonorepo reports whether root is this product repo. Checking
// out its own tree would overwrite nest --watch sources and kill 8787.
func LooksLikeWawMonorepo(root string) bool {
	_, err := os.Stat(filepath.Join(root, "services", "agent-service", "src", "api", "bdy.controller.ts"))
	if err != nil {
		return false
	}
	_, err = os.Stat(filepath.Join(root, "native", "bdy-core"))
	return err == nil
}
