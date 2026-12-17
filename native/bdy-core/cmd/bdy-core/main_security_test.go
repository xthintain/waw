package main

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"unicode/utf8"

	"baiduyunStorage/internal/baidu"
	"baiduyunStorage/internal/bdynd/timeline"
	"baiduyunStorage/internal/config"
)

func TestSanitizeErrorTextRedactsCredentialsAndURLs(t *testing.T) {
	raw := "Get https://pan.baidu.com/rest/2.0/x?access_token=SECRET123&client_secret=\"topsecret\": dial tcp failed\nAuthorization: Bearer abc.def-ghi"
	got := sanitizeErrorText(raw)
	for _, secret := range []string{"SECRET123", "topsecret", "abc.def-ghi", "https://pan.baidu.com"} {
		if strings.Contains(got, secret) {
			t.Fatalf("sanitized error still contains %q: %s", secret, got)
		}
	}
	if !strings.Contains(got, "[URL_REDACTED]") {
		t.Fatalf("expected URL redaction marker: %s", got)
	}
	if !strings.Contains(got, "Bearer [REDACTED]") {
		t.Fatalf("expected bearer redaction marker: %s", got)
	}
	if strings.ContainsAny(got, "\n\r\t\x00") {
		t.Fatalf("control characters not stripped: %q", got)
	}

	long := sanitizeErrorText(strings.Repeat("a", 1000))
	if utf8.RuneCountInString(long) > 401 || !strings.HasSuffix(long, "…") {
		t.Fatalf("long error not bounded: len=%d", utf8.RuneCountInString(long))
	}
}

func TestFailSanitizesRPCMessage(t *testing.T) {
	resp := fail(context.Background(), response{ID: "req-1"}, errors.New("https://example.com/api?token=supersecret literal-token"))
	if resp.OK {
		t.Fatal("expected failure response")
	}
	if resp.ID != "req-1" {
		t.Fatalf("id=%q", resp.ID)
	}
	if strings.Contains(resp.Error, "supersecret") || strings.Contains(resp.Error, "https://example.com") {
		t.Fatalf("rpc error leaked: %s", resp.Error)
	}
}

func TestNetdiskRmRejectsRootAndEmptyPathsBeforeRemoteCall(t *testing.T) {
	hits := 0
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		hits++
		t.Errorf("unexpected remote request: %s", r.URL.String())
	}))
	defer server.Close()
	c := newTestCore(t)
	c.panClientFor = func() (baidu.Client, error) {
		return baidu.Client{Config: config.Config{AccessToken: "tok"}, HTTP: server.Client(), PanURL: server.URL}, nil
	}
	cases := []string{
		`{"space":"cmd","path":""}`,
		`{"space":"cmd","path":"."}`,
		`{"space":"cmd","path":"/"}`,
		`{"space":"cmd","path":"` + timeline.AppRoot + `"}`,
		`{"space":"cmd","paths":["logs/ok","."]}`,
		`{"space":"home","path":""}`,
		`{"space":"home","path":"/"}`,
	}
	for _, raw := range cases {
		if _, err := c.netdiskCmd(context.Background(), "netdisk.rm", json.RawMessage(raw)); err == nil {
			t.Fatalf("expected rejection for %s", raw)
		}
	}
	if hits != 0 {
		t.Fatalf("remote calls=%d", hits)
	}
}

func TestCoreCachesAreBoundedLRU(t *testing.T) {
	dirs := []string{t.TempDir(), t.TempDir(), t.TempDir()}
	c := newTestCore(t)
	c.repoLimit = 2
	c.storeLimit = 2
	r1, err := c.ensureRepo(dirs[0])
	if err != nil {
		t.Fatal(err)
	}
	r2, err := c.ensureRepo(dirs[1])
	if err != nil {
		t.Fatal(err)
	}
	// Touch dirs[0] so dirs[1] becomes the least recently used repo.
	if _, err := c.repo(dirs[0]); err != nil {
		t.Fatal(err)
	}
	r3, err := c.ensureRepo(dirs[2])
	if err != nil {
		t.Fatal(err)
	}

	unlock := c.lockRepos()
	keys := map[string]bool{}
	for k := range c.repos {
		keys[k] = true
	}
	order := append([]string(nil), c.repoOrder...)
	unlock()
	if len(keys) != 2 || !keys[dirs[0]] || !keys[dirs[2]] || keys[dirs[1]] {
		t.Fatalf("repo cache keys=%v order=%v", keys, order)
	}
	if len(order) != 2 || order[0] != dirs[0] || order[1] != dirs[2] {
		t.Fatalf("repo LRU order=%v", order)
	}

	s1, err := c.localStore(*r1)
	if err != nil {
		t.Fatal(err)
	}
	s2, err := c.localStore(*r2)
	if err != nil {
		t.Fatal(err)
	}
	// Touch s1 so s2 becomes the LRU entry.
	if _, err := c.localStore(*r1); err != nil {
		t.Fatal(err)
	}
	s3, err := c.localStore(*r3)
	if err != nil {
		t.Fatal(err)
	}
	if err := s1.DB.Ping(); err != nil {
		t.Fatalf("recently touched store should remain open: %v", err)
	}
	if err := s2.DB.Ping(); err == nil {
		t.Fatal("evicted store should be closed")
	}
	if err := s3.DB.Ping(); err != nil {
		t.Fatalf("newest store should be open: %v", err)
	}
	unlockStore := c.lockStore()
	storeKeys := map[string]bool{}
	for k := range c.stores {
		storeKeys[k] = true
	}
	unlockStore()
	if len(storeKeys) != 2 || !storeKeys[dirs[0]] || !storeKeys[dirs[2]] || storeKeys[dirs[1]] {
		t.Fatalf("store cache keys=%v", storeKeys)
	}
}

func TestEnsureRepoAndFrontEndsStillWorkAfterCacheEviction(t *testing.T) {
	dir1 := t.TempDir()
	dir2 := t.TempDir()
	t.Setenv("BDY_CONFIG_HOME", t.TempDir())
	t.Setenv("BDY_ACCESS_TOKEN", "")
	if err := os.WriteFile(filepath.Join(dir1, "a.txt"), []byte("a"), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dir2, "b.txt"), []byte("b"), 0o644); err != nil {
		t.Fatal(err)
	}
	c := newTestCore(t)
	c.repoLimit = 1
	if _, err := c.snapshotTree(context.Background(), snapshotParams{Root: dir1, Message: "one"}); err != nil {
		t.Fatal(err)
	}
	if _, err := c.snapshotTree(context.Background(), snapshotParams{Root: dir2, Message: "two"}); err != nil {
		t.Fatal(err)
	}
	if _, err := c.snapshotTree(context.Background(), snapshotParams{Root: dir1, Message: "again"}); err != nil {
		t.Fatal(err)
	}
}
