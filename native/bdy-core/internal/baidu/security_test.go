package baidu

import (
	"context"
	"errors"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"baiduyunStorage/internal/config"
)

func TestTransportErrorsRedactURLAndToken(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(http.ResponseWriter, *http.Request) {}))
	closedURL := server.URL
	server.Close()

	const token = "super-secret-access-token"
	client := Client{Config: config.Config{AccessToken: token}, HTTP: server.Client(), PanURL: closedURL}
	_, err := client.List(context.Background(), "/apps/baiduyunStorage/logs")
	if err == nil {
		t.Fatal("expected transport error")
	}
	got := err.Error()
	if strings.Contains(got, token) || strings.Contains(got, closedURL) || strings.Contains(got, "http://") {
		t.Fatalf("transport error leaked URL/token: %s", got)
	}
	if !strings.Contains(got, "baidu http request failed") {
		t.Fatalf("missing operation context: %s", got)
	}
}

func TestDownloadTransportErrorsRedactURLAndToken(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(http.ResponseWriter, *http.Request) {}))
	closedURL := server.URL
	server.Close()
	const token = "super-secret-access-token"
	client := Client{Config: config.Config{AccessToken: token}, HTTP: server.Client()}
	dest := filepath.Join(t.TempDir(), "file.bin")
	err := client.Download(context.Background(), closedURL+"/file?sign=abc", dest)
	if err == nil {
		t.Fatal("expected transport error")
	}
	got := err.Error()
	if strings.Contains(got, token) || strings.Contains(got, closedURL) || strings.Contains(got, "http://") {
		t.Fatalf("download error leaked URL/token: %s", got)
	}
	if !strings.Contains(got, "baidu download request failed") {
		t.Fatalf("missing operation context: %s", got)
	}
}

func TestDownloadUsesRandomTempAndLeavesPredictablePathAlone(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_, _ = w.Write([]byte("fresh-content"))
	}))
	defer server.Close()
	client := Client{Config: config.Config{AccessToken: "tok"}, HTTP: server.Client()}

	dir := t.TempDir()
	dest := filepath.Join(dir, "file.bin")
	legacy := dest + ".bdy-download"
	if err := os.WriteFile(legacy, []byte("sentinel"), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := client.DownloadWithProgress(context.Background(), server.URL+"/file", dest, nil); err != nil {
		t.Fatal(err)
	}
	data, err := os.ReadFile(dest)
	if err != nil || string(data) != "fresh-content" {
		t.Fatalf("dest=%q err=%v", data, err)
	}
	if got, err := os.ReadFile(legacy); err != nil || string(got) != "sentinel" {
		t.Fatalf("predictable temp path was touched: %q err=%v", got, err)
	}
	entries, err := os.ReadDir(dir)
	if err != nil {
		t.Fatal(err)
	}
	for _, e := range entries {
		if strings.HasPrefix(e.Name(), ".bdy-download-") {
			t.Fatalf("temporary download file left behind: %s", e.Name())
		}
	}

	// Rename failure must clean up the random temp file as well.
	dir2 := t.TempDir()
	blockedDest := filepath.Join(dir2, "occupied")
	if err := os.MkdirAll(blockedDest, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := client.DownloadWithProgress(context.Background(), server.URL+"/file", blockedDest, nil); err == nil {
		t.Fatal("expected rename over directory to fail")
	}
	entries, err = os.ReadDir(dir2)
	if err != nil {
		t.Fatal(err)
	}
	if len(entries) != 1 || entries[0].Name() != "occupied" {
		t.Fatalf("download temp not cleaned on failure: %v", entries)
	}
}

func TestSanitizeTransportErrorPreservesContextSentinels(t *testing.T) {
	err := sanitizeTransportError("op", context.Canceled)
	if !errors.Is(err, context.Canceled) {
		t.Fatalf("context.Canceled not preserved: %v", err)
	}
	err = sanitizeTransportError("op", context.DeadlineExceeded)
	if !errors.Is(err, context.DeadlineExceeded) {
		t.Fatalf("deadline not preserved: %v", err)
	}
}
