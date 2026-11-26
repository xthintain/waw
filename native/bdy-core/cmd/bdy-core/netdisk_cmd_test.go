package main

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"baiduyunStorage/internal/baidu"
	"baiduyunStorage/internal/bdynd/timeline"
	"baiduyunStorage/internal/config"
)

func TestResolveCloudPath(t *testing.T) {
	p, err := resolveCloudPath("cmd", "logs")
	if err != nil || p != timeline.AppRoot+"/logs" {
		t.Fatalf("cmd relative: %s %v", p, err)
	}
	p, err = resolveCloudPath("", "")
	if err != nil || p != timeline.AppRoot {
		t.Fatalf("cmd default: %s %v", p, err)
	}
	if _, err := resolveCloudPath("cmd", "/Document"); err == nil {
		t.Fatal("cmd must reject paths outside app root")
	}
	p, err = resolveCloudPath("home", "/Document")
	if err != nil || p != "/Document" {
		t.Fatalf("home abs: %s %v", p, err)
	}
}

func TestSplitDest(t *testing.T) {
	d, n := splitDest("/apps/baiduyunStorage/a.txt", "/apps/baiduyunStorage/dir/")
	if d != "/apps/baiduyunStorage/dir" || n != "a.txt" {
		t.Fatalf("dir dest %s %s", d, n)
	}
	d, n = splitDest("/apps/baiduyunStorage/a.txt", "/apps/baiduyunStorage/b.txt")
	if d != "/apps/baiduyunStorage" || n != "b.txt" {
		t.Fatalf("file dest %s %s", d, n)
	}
}

func TestNetdiskLsAndCopyRPC(t *testing.T) {
	var lastOpera, lastFilelist string
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		q := r.URL.Query()
		switch q.Get("method") {
		case "list":
			if q.Get("dir") != timeline.AppRoot+"/logs" {
				t.Fatalf("dir=%s", q.Get("dir"))
			}
			_ = json.NewEncoder(w).Encode(map[string]any{
				"errno": 0,
				"list": []map[string]any{{
					"path":            timeline.AppRoot + "/logs/a.txt",
					"server_filename": "a.txt",
					"size":            3,
					"isdir":           0,
				}},
			})
		case "filemanager":
			lastOpera = q.Get("opera")
			body, _ := io.ReadAll(r.Body)
			lastFilelist = string(body)
			_ = json.NewEncoder(w).Encode(map[string]any{"errno": 0})
		default:
			t.Fatalf("method=%s", q.Get("method"))
		}
	}))
	defer server.Close()

	c := newTestCore(t)
	c.panClientFor = func() (baidu.Client, error) {
		return baidu.Client{Config: config.Config{AccessToken: "tok"}, HTTP: server.Client(), PanURL: server.URL}, nil
	}
	ctx := context.Background()
	listed, err := c.netdiskCmd(ctx, "netdisk.ls", json.RawMessage(`{"path":"logs"}`))
	if err != nil {
		t.Fatal(err)
	}
	raw, _ := json.Marshal(listed["entries"])
	if !strings.Contains(string(raw), "a.txt") {
		t.Fatalf("entries=%s", raw)
	}
	copied, err := c.netdiskCmd(ctx, "netdisk.cp", json.RawMessage(`{"from":"logs/a.txt","to":"logs/b.txt"}`))
	if err != nil {
		t.Fatal(err)
	}
	if lastOpera != "copy" {
		t.Fatalf("opera=%s", lastOpera)
	}
	if !strings.Contains(lastFilelist, "newname") || copied["newName"] != "b.txt" {
		t.Fatalf("filelist=%s result=%+v", lastFilelist, copied)
	}
}

func TestNetdiskCmdNeedsCredentials(t *testing.T) {
	t.Setenv("BDY_CONFIG_HOME", t.TempDir())
	t.Setenv("BDY_ACCESS_TOKEN", "")
	c := newTestCore(t)
	_, err := c.netdiskCmd(context.Background(), "netdisk.ls", json.RawMessage(`{}`))
	if err == nil || !strings.Contains(err.Error(), "credentials") {
		t.Fatalf("err=%v", err)
	}
}
