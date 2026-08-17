package main

import (
	"bytes"
	"context"
	"encoding/json"
	"testing"
)

// fakeWriter：捕获 daemon 写出的帧。
type fakeWriter struct {
	buf bytes.Buffer
}

func (f *fakeWriter) WriteFrame(payload []byte) error {
	_, err := f.buf.Write(payload)
	return err
}

// newTestDaemon：构造一个使用 fakeWriter 的 daemon（不连真实 WS、不派真实 worker 进程）。
func newTestDaemon(t *testing.T, cfg daemonConfig) (*daemon, *fakeWriter) {
	t.Helper()
	w := &fakeWriter{}
	d := &daemon{
		cfg:           cfg,
		daemonAgentID: cfg.agentID + ":daemon",
		frames:        w,
		cancels:       make(map[string]context.CancelFunc),
	}
	return d, w
}

func callRPC(t *testing.T, d *daemon, method string) map[string]interface{} {
	t.Helper()
	req := request{ID: "1", Method: method, Token: d.cfg.token}
	if err := d.handleDaemonRPC(req); err != nil {
		t.Fatalf("handleDaemonRPC(%s): %v", method, err)
	}
	var resp response
	b := d.frames.(*fakeWriter).buf.Bytes()
	if err := json.Unmarshal(b, &resp); err != nil {
		t.Fatalf("unmarshal resp: %v", err)
	}
	// 复位 buffer
	d.frames.(*fakeWriter).buf.Reset()
	if !resp.OK {
		t.Fatalf("method %s not ok: %s", method, resp.Error)
	}
	m, _ := resp.Result.(map[string]interface{})
	return m
}

func TestDaemonStatusAlive(t *testing.T) {
	d, _ := newTestDaemon(t, daemonConfig{agentID: "pod-a", token: "tok"})
	d.state = workerStopped

	res := callRPC(t, d, "daemon_status")
	if res["agentId"] != "pod-a:daemon" {
		t.Errorf("agentId=%v", res["agentId"])
	}
	if res["daemon"] != "alive" {
		t.Errorf("daemon=%v", res["daemon"])
	}
	wk, _ := res["worker"].(map[string]interface{})
	if wk == nil || wk["state"] != "stopped" {
		t.Errorf("worker state=%v", wk)
	}
}

func TestDaemonStopSetsStopped(t *testing.T) {
	d, _ := newTestDaemon(t, daemonConfig{agentID: "pod-a", token: "tok"})
	d.state = workerRunning
	d.stopWorker()
	// stop 后状态应为 stopped，且 stopRequested=true（不再自启）
	if d.state != workerStopped {
		t.Errorf("state=%s", d.state)
	}
	if !d.stopRequested {
		t.Errorf("stopRequested should be true")
	}
}

func TestDaemonStartRestartDispatch(t *testing.T) {
	d, _ := newTestDaemon(t, daemonConfig{agentID: "pod-a", token: "tok"})
	d.state = workerStopped
	d.stopRequested = true

	res := callRPC(t, d, "daemon_start")
	// 这里没有真二进制 worker，startWorker 会失败；但分派不应 panic。
	// 断言会返回或 error；这里只验证「能处理且不崩」，error 分支返回 !ok。
	_ = res
	// 再次确认 restart 可被handle（不 panic）
	callRPCSafe(t, d, "daemon_restart")
	callRPCSafe(t, d, "daemon_stop")
}

// callRPC 的一个不要求 ok 的变体，用于异常路径。
func callRPCSafe(t *testing.T, d *daemon, method string) {
	t.Helper()
	req := request{ID: "1", Method: method, Token: d.cfg.token}
	if err := d.handleDaemonRPC(req); err != nil {
		t.Fatalf("handle: %v", err)
	}
	d.frames.(*fakeWriter).buf.Reset()
}
