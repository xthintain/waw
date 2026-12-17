package main

import (
	"context"
	"encoding/json"
	"io"
	"os"
	"path/filepath"
	"sync"
	"testing"
	"time"

	"baiduyunStorage/internal/bdynd/timeline"
)

// TestServeCoreHandlesPingWhileFlushBlocked is the F51 regression: a long
// netdisk.sync.flush must not serialize unrelated RPCs behind it.
func TestServeCoreHandlesPingWhileFlushBlocked(t *testing.T) {
	dir := t.TempDir()
	t.Setenv("BDY_CONFIG_HOME", t.TempDir())
	t.Setenv("BDY_ACCESS_TOKEN", "")
	if err := os.WriteFile(filepath.Join(dir, "a.txt"), []byte("local"), 0o644); err != nil {
		t.Fatal(err)
	}
	c := newTestCore(t)
	started := make(chan struct{})
	release := make(chan struct{})
	var releaseOnce sync.Once
	unblock := func() { releaseOnce.Do(func() { close(release) }) }
	defer unblock()
	xfer := &blockingXfer{memXfer: memXfer{files: map[string][]byte{}}, started: started, release: release}
	c.transferFor = func() timeline.RemoteTransfer { return xfer }
	if _, err := c.snapshotTree(context.Background(), snapshotParams{Root: dir, Message: "queued"}); err != nil {
		t.Fatal(err)
	}

	inR, inW := io.Pipe()
	outR, outW := io.Pipe()
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	serveDone := make(chan error, 1)
	go func() { serveDone <- serveCore(ctx, c, inR, outW) }()

	responses := make(chan response, 4)
	go func() {
		for {
			body, err := readFrame(outR)
			if err != nil {
				return
			}
			var resp response
			if err := json.Unmarshal(body, &resp); err != nil {
				return
			}
			responses <- resp
		}
	}()
	defer inW.Close()

	flushParams, _ := json.Marshal(statusParams{Root: dir})
	if err := writeFrame(inW, mustJSON(request{ID: "flush", Method: "netdisk.sync.flush", Params: flushParams})); err != nil {
		t.Fatal(err)
	}
	select {
	case <-started:
	case <-time.After(2 * time.Second):
		unblock()
		inW.Close()
		t.Fatal("flush did not start uploading")
	}

	// While flush is blocked in remote I/O, ping must still be answered.
	if err := writeFrame(inW, mustJSON(request{ID: "ping", Method: "ping"})); err != nil {
		t.Fatal(err)
	}
	waitResponse := func(id string) response {
		select {
		case resp := <-responses:
			if resp.ID != id {
				t.Fatalf("want response %q, got %+v", id, resp)
			}
			return resp
		case <-time.After(2 * time.Second):
			t.Fatalf("timed out waiting for %s response", id)
			return response{}
		}
	}
	ping := waitResponse("ping")
	if !ping.OK {
		t.Fatalf("ping failed: %s", ping.Error)
	}

	unblock()
	flushed := waitResponse("flush")
	if !flushed.OK {
		t.Fatalf("flush failed: %s", flushed.Error)
	}

	_ = inW.Close()
	select {
	case err := <-serveDone:
		if err != nil {
			t.Fatalf("serveCore: %v", err)
		}
	case <-time.After(2 * time.Second):
		t.Fatal("serveCore did not exit after stdin closed")
	}
}
