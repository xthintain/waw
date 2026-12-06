package baidu

import (
	"context"
	"crypto/md5"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"sync"
	"testing"
	"time"

	"baiduyunStorage/internal/config"
)

func TestSliceMD5HashesFirst256K(t *testing.T) {
	path := filepath.Join(t.TempDir(), "slice.bin")
	payload := make([]byte, SliceMD5Size*3)
	for i := range payload {
		payload[i] = byte(i)
	}
	if err := os.WriteFile(path, payload, 0o644); err != nil {
		t.Fatal(err)
	}
	sum := md5.Sum(payload[:SliceMD5Size])
	want := hex.EncodeToString(sum[:])
	got, err := SliceMD5(path)
	if err != nil {
		t.Fatal(err)
	}
	if got != want {
		t.Fatalf("SliceMD5=%s want %s", got, want)
	}
	// A short file hashes only its own bytes, never padding.
	short := filepath.Join(t.TempDir(), "short.bin")
	if err := os.WriteFile(short, []byte("abc"), 0o644); err != nil {
		t.Fatal(err)
	}
	got, err = SliceMD5(short)
	if err != nil {
		t.Fatal(err)
	}
	if got != "900150983cd24fb0d6963f7d28e17f72" {
		t.Fatalf("short SliceMD5=%s", got)
	}
}

func TestResumableUploadResetsRejectedSession(t *testing.T) {
	t.Setenv("BDY_UPLOAD_CONCURRENCY", "1")
	t.Setenv("BDY_UPLOAD_CHUNK_SIZE", "4M")

	var mu sync.Mutex
	precreates := 0
	creates := 0
	parts := 0
	var server *httptest.Server
	server = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/rest/2.0/xpan/file":
			switch r.URL.Query().Get("method") {
			case "precreate":
				mu.Lock()
				precreates++
				uploadID := fmt.Sprintf("up-reset-%d", precreates)
				mu.Unlock()
				_ = json.NewEncoder(w).Encode(precreateResponse{UploadID: uploadID, BlockList: []int{0, 1}})
			case "create":
				mu.Lock()
				creates++
				attempt := creates
				mu.Unlock()
				if attempt == 1 {
					// The dead session the old host address produced.
					_ = json.NewEncoder(w).Encode(map[string]any{"errno": 31355, "errmsg": "参数异常", "request_id": 42})
					return
				}
				_ = json.NewEncoder(w).Encode(map[string]int{"errno": 0})
			}
		case "/rest/2.0/pcs/file":
			if r.URL.Query().Get("method") != "locateupload" {
				t.Fatalf("unexpected pcs file method %s", r.URL.Query().Get("method"))
			}
			_ = json.NewEncoder(w).Encode(map[string]any{
				"error_code": 0,
				"expire":     60,
				"servers":    []map[string]string{{"server": server.URL}},
			})
		case "/rest/2.0/pcs/superfile2":
			mu.Lock()
			parts++
			mu.Unlock()
			_ = r.ParseMultipartForm(ChunkSize + 1024)
			_ = json.NewEncoder(w).Encode(uploadPartResponse{Errno: 0})
		default:
			t.Fatalf("unexpected path %s", r.URL.Path)
		}
	}))
	defer server.Close()

	path := filepath.Join(t.TempDir(), "reset.bin")
	f, err := os.Create(path)
	if err != nil {
		t.Fatal(err)
	}
	if err := f.Truncate(int64(ChunkSize * 2)); err != nil {
		t.Fatal(err)
	}
	if err := f.Close(); err != nil {
		t.Fatal(err)
	}
	client := Client{Config: config.Config{AccessToken: "tok"}, HTTP: server.Client(), PanURL: server.URL, PCSURL: server.URL}
	var checkpoints []UploadResume
	checkpoint := func(state UploadResume) error {
		mu.Lock()
		defer mu.Unlock()
		checkpoints = append(checkpoints, state)
		return nil
	}
	if err := client.UploadFileResumable(context.Background(), path, "/apps/baiduyunStorage/reset.bin", UploadResume{}, checkpoint); err != nil {
		t.Fatal(err)
	}
	mu.Lock()
	defer mu.Unlock()
	if precreates != 2 || creates != 2 {
		t.Fatalf("precreates=%d creates=%d, want 2/2", precreates, creates)
	}
	if parts != 4 {
		t.Fatalf("parts=%d want 4 (2 per session)", parts)
	}
	resetSeen := false
	for _, state := range checkpoints {
		if state.UploadID == "" {
			resetSeen = true
		}
	}
	if !resetSeen {
		t.Fatalf("no cleared checkpoint after 31355: %+v", checkpoints)
	}
}

func TestResumableUploadKeepsSessionOnOtherErrors(t *testing.T) {
	t.Setenv("BDY_UPLOAD_CONCURRENCY", "1")
	t.Setenv("BDY_UPLOAD_CHUNK_SIZE", "4M")

	var mu sync.Mutex
	precreates := 0
	creates := 0
	var server *httptest.Server
	server = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/rest/2.0/xpan/file":
			switch r.URL.Query().Get("method") {
			case "precreate":
				mu.Lock()
				precreates++
				mu.Unlock()
				_ = json.NewEncoder(w).Encode(precreateResponse{UploadID: "up-keep-session", BlockList: []int{0}})
			case "create":
				mu.Lock()
				creates++
				mu.Unlock()
				_ = json.NewEncoder(w).Encode(map[string]any{"errno": -7, "errmsg": "file already exists"})
			}
		case "/rest/2.0/pcs/file":
			_ = json.NewEncoder(w).Encode(map[string]any{
				"error_code": 0,
				"expire":     60,
				"servers":    []map[string]string{{"server": server.URL}},
			})
		case "/rest/2.0/pcs/superfile2":
			_ = r.ParseMultipartForm(ChunkSize + 1024)
			_ = json.NewEncoder(w).Encode(uploadPartResponse{Errno: 0})
		}
	}))
	defer server.Close()

	path := filepath.Join(t.TempDir(), "keep.bin")
	f, err := os.Create(path)
	if err != nil {
		t.Fatal(err)
	}
	if err := f.Truncate(int64(ChunkSize)); err != nil {
		t.Fatal(err)
	}
	if err := f.Close(); err != nil {
		t.Fatal(err)
	}
	client := Client{Config: config.Config{AccessToken: "tok"}, HTTP: server.Client(), PanURL: server.URL, PCSURL: server.URL}
	err = client.UploadFileResumable(context.Background(), path, "/apps/baiduyunStorage/keep.bin", UploadResume{}, nil)
	if err == nil {
		t.Fatal("expected the create error to surface")
	}
	mu.Lock()
	defer mu.Unlock()
	if precreates != 1 || creates != 1 {
		t.Fatalf("precreates=%d creates=%d, want 1/1 (no reset for non-session errors)", precreates, creates)
	}
}

func TestResumableUploadRunsPartsConcurrentlyAndCachesUserInfo(t *testing.T) {
	t.Setenv("BDY_UPLOAD_CONCURRENCY", "4")
	t.Setenv("BDY_UPLOAD_CHUNK_SIZE", "4M")

	var (
		mu          sync.Mutex
		inFlight    int
		maxInFlight int
		uinfoCalls  int
		server      *httptest.Server
	)
	server = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/rest/2.0/xpan/nas":
			mu.Lock()
			uinfoCalls++
			mu.Unlock()
			_ = json.NewEncoder(w).Encode(UserInfo{Errno: 0, ErrMsg: "succ", VIPType: VIPSuper})
		case "/rest/2.0/xpan/file":
			switch r.URL.Query().Get("method") {
			case "precreate":
				_ = json.NewEncoder(w).Encode(precreateResponse{UploadID: "up-par", BlockList: []int{0, 1, 2, 3}})
			case "create":
				_ = json.NewEncoder(w).Encode(map[string]int{"errno": 0})
			}
		case "/rest/2.0/pcs/file":
			_ = json.NewEncoder(w).Encode(map[string]any{
				"error_code": 0,
				"expire":     60,
				"servers":    []map[string]string{{"server": server.URL}},
			})
		case "/rest/2.0/pcs/superfile2":
			mu.Lock()
			inFlight++
			if inFlight > maxInFlight {
				maxInFlight = inFlight
			}
			mu.Unlock()
			time.Sleep(30 * time.Millisecond)
			_ = r.ParseMultipartForm(ChunkSize + 1024)
			mu.Lock()
			inFlight--
			mu.Unlock()
			_ = json.NewEncoder(w).Encode(uploadPartResponse{Errno: 0})
		default:
			t.Fatalf("unexpected path %s", r.URL.Path)
		}
	}))
	defer server.Close()

	path := filepath.Join(t.TempDir(), "parallel.bin")
	f, err := os.Create(path)
	if err != nil {
		t.Fatal(err)
	}
	if err := f.Truncate(int64(ChunkSize * 4)); err != nil {
		t.Fatal(err)
	}
	if err := f.Close(); err != nil {
		t.Fatal(err)
	}

	client := Client{Config: config.Config{AccessToken: "tok-cache"}, HTTP: server.Client(), PanURL: server.URL, PCSURL: server.URL}
	var checkpoints []UploadResume
	checkpoint := func(state UploadResume) error {
		mu.Lock()
		checkpoints = append(checkpoints, state)
		mu.Unlock()
		return nil
	}
	if err := client.UploadFileResumable(context.Background(), path, "/apps/baiduyunStorage/parallel.bin", UploadResume{}, checkpoint); err != nil {
		t.Fatal(err)
	}

	// Verify cachedUserInfo only calls uinfo once across repeated lookups.
	t.Setenv("BDY_UPLOAD_CHUNK_SIZE", "auto")
	_ = client.uploadChunkSize(context.Background(), 512*1024*1024)
	_ = client.uploadChunkSize(context.Background(), 512*1024*1024)

	mu.Lock()
	defer mu.Unlock()
	if maxInFlight < 2 {
		t.Fatalf("maxInFlight=%d, want >=2 for concurrent resumable parts", maxInFlight)
	}
	if uinfoCalls != 1 {
		t.Fatalf("uinfoCalls=%d, want 1 (cached)", uinfoCalls)
	}
	if len(checkpoints) != 5 { // 1 precreate + 4 parts
		t.Fatalf("checkpoints=%d, want 5", len(checkpoints))
	}
}
