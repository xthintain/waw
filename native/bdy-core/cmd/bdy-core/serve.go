package main

import (
	"context"
	"encoding/binary"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"sync"
)

func writeFrame(w io.Writer, payload []byte) error {
	if len(payload) > maxFrameBytes {
		return fmt.Errorf("frame too large: %d", len(payload))
	}
	hdr := make([]byte, 4)
	binary.BigEndian.PutUint32(hdr, uint32(len(payload)))
	if _, err := w.Write(hdr); err != nil {
		return err
	}
	_, err := w.Write(payload)
	return err
}

func readFrame(r io.Reader) ([]byte, error) {
	hdr := make([]byte, 4)
	if _, err := io.ReadFull(r, hdr); err != nil {
		return nil, err
	}
	n := binary.BigEndian.Uint32(hdr)
	if n == 0 || n > maxFrameBytes {
		return nil, fmt.Errorf("invalid frame size %d", n)
	}
	body := make([]byte, n)
	if _, err := io.ReadFull(r, body); err != nil {
		return nil, err
	}
	return body, nil
}

func serve(ctx context.Context, in io.Reader, out io.Writer) error {
	c := newCore()
	return serveCore(ctx, c, in, out)
}

// serveCore reads requests serially but dispatches each handler concurrently,
// and serializes response frames with a write mutex. Slow remote I/O (notably
// netdisk.sync.flush) therefore no longer blocks ping/tree.* or other RPCs.
func serveCore(ctx context.Context, c *core, in io.Reader, out io.Writer) error {
	stopRetry := make(chan struct{})
	defer close(stopRetry)
	c.startSyncRetry(retryIntervalFromEnv(), stopRetry)
	var writeMu sync.Mutex
	var inflight sync.WaitGroup
	defer inflight.Wait()
	writeResponse := func(resp response) {
		writeMu.Lock()
		defer writeMu.Unlock()
		_ = writeFrame(out, mustJSON(resp))
	}
	for {
		body, err := readFrame(in)
		if err != nil {
			if errors.Is(err, io.EOF) || errors.Is(err, io.ErrUnexpectedEOF) {
				return nil
			}
			return err
		}
		var req request
		if err := json.Unmarshal(body, &req); err != nil {
			// 帧解析失败：回一条错误响应避免卡死
			writeResponse(response{ID: "", OK: false, Error: "bad frame: " + sanitizeErrorText(err.Error())})
			continue
		}
		inflight.Add(1)
		go func(req request) {
			defer inflight.Done()
			writeResponse(c.handle(ctx, req))
		}(req)
	}
}

func mustJSON(v interface{}) []byte {
	b, err := json.Marshal(v)
	if err != nil {
		return []byte(`{"ok":false,"error":"marshal failed"}`)
	}
	return b
}
