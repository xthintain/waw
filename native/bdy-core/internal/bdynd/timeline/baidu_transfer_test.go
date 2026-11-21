package timeline

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"os"
	"testing"

	"baiduyunStorage/internal/baidu"
	"baiduyunStorage/internal/config"
)

func listErrnoServer(t *testing.T, errno int) *httptest.Server {
	t.Helper()
	return httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if got := r.URL.Query().Get("method"); got != "list" {
			t.Errorf("method = %q, want list", got)
		}
		_ = json.NewEncoder(w).Encode(map[string]any{"errno": errno})
	}))
}

func testBaiduTransfer(server *httptest.Server) BaiduTransfer {
	return BaiduTransfer{Client: baidu.Client{
		Config: config.Config{AccessToken: "tok"},
		HTTP:   server.Client(),
		PanURL: server.URL,
	}}
}

func TestBaiduTransferExistsMissingDirectoryIsAbsent(t *testing.T) {
	server := listErrnoServer(t, -9)
	defer server.Close()

	exists, err := testBaiduTransfer(server).Exists(context.Background(), "/apps/baiduyunStorage/nd/repos/fresh/project.json")
	if err != nil {
		t.Fatalf("err = %v, want nil for a missing parent", err)
	}
	if exists {
		t.Fatal("exists = true, want false")
	}
}

func TestBaiduTransferExistsProviderErrorPropagates(t *testing.T) {
	server := listErrnoServer(t, -7)
	defer server.Close()

	_, err := testBaiduTransfer(server).Exists(context.Background(), "/apps/baiduyunStorage/nd/repos/fresh/project.json")
	if err == nil {
		t.Fatal("err = nil, want provider error")
	}
	var apiErr *baidu.APIError
	if !errors.As(err, &apiErr) || apiErr.Code != -7 {
		t.Fatalf("err = %v, want errno -7", err)
	}
}

func TestBaiduTransferListFilesMissingDirectoryIsEmpty(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if got := r.URL.Query().Get("method"); got != "listall" {
			t.Errorf("method = %q, want listall", got)
		}
		_ = json.NewEncoder(w).Encode(map[string]any{"errno": -9})
	}))
	defer server.Close()

	files, err := testBaiduTransfer(server).ListFiles(context.Background(), "/apps/baiduyunStorage/nd/repos/fresh/refs/heads")
	if err != nil {
		t.Fatalf("err = %v, want nil for a missing directory", err)
	}
	if len(files) != 0 {
		t.Fatalf("files = %v, want empty", files)
	}
}

func TestBaiduTransferDownloadMissingDirectoryIsNotExist(t *testing.T) {
	server := listErrnoServer(t, -9)
	defer server.Close()

	dir := t.TempDir()
	err := testBaiduTransfer(server).DownloadFile(context.Background(), "/apps/baiduyunStorage/nd/repos/fresh/project.json", dir+"/project.json")
	if !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("err = %v, want os.ErrNotExist", err)
	}
}
