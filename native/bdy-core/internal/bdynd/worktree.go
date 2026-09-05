package bdynd

import (
	"bytes"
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
	next := map[string]IndexEntry{}
	for _, entry := range entries {
		next[entry.Path] = entry
	}
	for _, entry := range sortedIndexEntries(current) {
		if _, ok := next[entry.Path]; ok {
			continue
		}
		if ignore.Ignored(entry.Path, false) {
			continue
		}
		_ = os.Remove(filepath.Join(r.Root, entry.Path))
	}
	for _, entry := range entries {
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
		dest := filepath.Join(r.Root, entry.Path)
		if prev, err := os.ReadFile(dest); err == nil && bytes.Equal(prev, data) {
			continue
		}
		if err := os.MkdirAll(filepath.Dir(dest), 0o755); err != nil {
			return err
		}
		if err := os.WriteFile(dest, data, 0o644); err != nil {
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
