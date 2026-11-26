//go:build windows

package config

import (
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

// Before the ACL fix, saving inherited the profile directory's ACEs, so the
// token file stayed readable by whoever that ACL admitted. icacls marks every
// inherited entry with "(I)"; a restricted file has none.
func TestSaveReplacesInheritedACL(t *testing.T) {
	dir := t.TempDir()
	t.Setenv("BDY_CONFIG_HOME", dir)
	if err := Save(Config{AccessToken: "token", ExpiresAt: time.Now().Add(time.Hour)}); err != nil {
		t.Fatal(err)
	}
	out, err := exec.Command("icacls", filepath.Join(dir, "config.json")).CombinedOutput()
	if err != nil {
		t.Fatalf("icacls: %v: %s", err, out)
	}
	if strings.Contains(string(out), "(I)") {
		t.Fatalf("config still has inherited ACL entries:\n%s", out)
	}
}
