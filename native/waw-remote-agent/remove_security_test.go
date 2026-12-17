package main

import (
	"encoding/json"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
)

func TestRemoveRefusesAncestorOfNestedRoot(t *testing.T) {
	outer := t.TempDir()
	middle := filepath.Join(outer, "middle")
	nested := filepath.Join(middle, "nested-root")
	if err := os.MkdirAll(nested, 0o755); err != nil {
		t.Fatal(err)
	}
	keep := filepath.Join(nested, "keep.txt")
	if err := os.WriteFile(keep, []byte("x"), 0o644); err != nil {
		t.Fatal(err)
	}
	// `middle` is inside the workspace root (so resolveInside allows it) but is
	// not itself a root; it is an ancestor of the nested configured root and
	// must not be recursively removed.
	a, out := directAgent(t, outer, nested)
	params, _ := json.Marshal(removeParams{Path: middle, Recursive: true})
	a.handleRemove(request{ID: "1", Params: params})
	if resp := decodeLast(t, out); resp.OK {
		t.Fatal("removing an ancestor of a configured root must be refused")
	}
	if _, err := os.Stat(keep); err != nil {
		t.Fatalf("nested root content was deleted: %v", err)
	}
	if _, err := os.Stat(middle); err != nil {
		t.Fatalf("ancestor directory was deleted: %v", err)
	}

	// A sibling directory that contains no root remains removable.
	out.Reset()
	sibling := filepath.Join(outer, "sibling")
	if err := os.MkdirAll(sibling, 0o755); err != nil {
		t.Fatal(err)
	}
	params, _ = json.Marshal(removeParams{Path: sibling, Recursive: true})
	a.handleRemove(request{ID: "2", Params: params})
	if resp := decodeLast(t, out); !resp.OK {
		t.Fatalf("sibling removal failed: %s", resp.Error)
	}
}

func TestContainsOrEqualsWindowsCaseFolding(t *testing.T) {
	base := filepath.Join(t.TempDir(), "RootDir")
	child := filepath.Join(base, "child")
	if !containsOrEquals(base, child) {
		t.Fatal("ancestor must contain child")
	}
	if !containsOrEquals(base, base) {
		t.Fatal("path must contain itself")
	}
	if containsOrEquals(child, base) {
		t.Fatal("child must not contain ancestor")
	}
	if containsOrEquals(base, filepath.Join(t.TempDir(), "other")) {
		t.Fatal("unrelated paths must not overlap")
	}
	if runtime.GOOS == "windows" {
		if !containsOrEquals(strings.ToUpper(base), child) {
			t.Fatal("Windows comparison must fold case")
		}
	}
}
