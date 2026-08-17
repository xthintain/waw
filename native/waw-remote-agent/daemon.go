package main

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/url"
	"os"
	"os/exec"
	"strings"
	"sync"
	"syscall"
	"time"

	"github.com/gorilla/websocket"
)

// daemonConfig：daemon 启动参数（由 main 传入）。
type daemonConfig struct {
	workspace string
	token     string
	agentID   string
	dialWS    string
}

// workerState：worker 子进程状态。
type workerState string

const (
	workerRunning  workerState = "running"
	workerStopped  workerState = "stopped"
	workerStarting workerState = "starting"
)

// daemonStatus：daemon_status RPC 返回体。
type daemonStatus struct {
	Daemon  string             `json:"daemon"`
	AgentID string             `json:"agentId"`
	Worker  workerStatusDetail `json:"worker"`
}

type workerStatusDetail struct {
	State workerState `json:"state"`
	PID   int         `json:"pid,omitempty"`
}

type daemonParams struct {
	// 预留：可传额外参数（如 restart 延迟）
	DelayMs int `json:"delayMs,omitempty"`
}

// daemon：常驻 supervisor。自身连控制面（agentId:daemon），派生子进程 worker。
type daemon struct {
	cfg           daemonConfig
	daemonAgentID string

	mu            sync.Mutex
	workerCmd     *exec.Cmd
	workerPID     int
	state         workerState
	stopRequested bool // 显式 stop 后不自动重启

	cancels map[string]context.CancelFunc
	frames  frameWriter
}

// synthFrameWriter：daemon 用 WS 连接写响应。
type synthFrameWriter struct {
	conn *websocket.Conn
	mu   sync.Mutex
}

func (w *synthFrameWriter) WriteFrame(payload []byte) error {
	w.mu.Lock()
	defer w.mu.Unlock()
	return w.conn.WriteMessage(websocket.BinaryMessage, payload)
}

func runDaemon(cfg daemonConfig) error {
	self, err := os.Executable()
	if err != nil {
		return err
	}
	d := &daemon{
		cfg:           cfg,
		daemonAgentID: cfg.agentID + ":daemon",
		cancels:       make(map[string]context.CancelFunc),
	}

	// 连接控制面（agentId:daemon），常驻
	if cfg.dialWS == "" {
		return fmt.Errorf("daemon requires --dial-ws")
	}
	conn, err := dialDaemonWS(cfg.dialWS, cfg.token, d.daemonAgentID, cfg.workspace)
	if err != nil {
		return fmt.Errorf("daemon dial: %w", err)
	}
	d.frames = &synthFrameWriter{conn: conn}
	defer conn.Close()

	// 启动 worker 子进程
	if err := d.startWorker(self); err != nil {
		return err
	}

	// 服务 daemon RPC（在主 goroutine 阻塞）
	return d.serveWS(conn)
}

func dialDaemonWS(wsURL, token, agentID, workspace string) (*websocket.Conn, error) {
	u, err := url.Parse(wsURL)
	if err != nil {
		return nil, err
	}
	q := u.Query()
	q.Set("token", token)
	q.Set("agentId", agentID)
	u.RawQuery = q.Encode()

	conn, _, err := websocket.DefaultDialer.Dial(u.String(), http.Header{})
	if err != nil {
		return nil, err
	}
	host, _ := os.Hostname()
	hello, _ := json.Marshal(helloMsg{
		Type:      "hello",
		AgentID:   agentID,
		Token:     token,
		Workspace: workspace,
		Hostname:  host,
	})
	if err := conn.WriteMessage(websocket.TextMessage, hello); err != nil {
		conn.Close()
		return nil, err
	}
	return conn, nil
}

// startWorker：派生 worker 子进程（同一 binary, --daemon-worker）。
func (d *daemon) startWorker(self string) error {
	args := []string{
		"--daemon-worker",
		"--workspace", d.cfg.workspace,
		"--token", d.cfg.token,
		"--agent-id", d.cfg.agentID,
		"--dial-ws", d.cfg.dialWS,
	}
	cmd := exec.Command(self, args...)
	cmd.Stdout = os.Stdout
	cmd.Stderr = os.Stderr
	if err := cmd.Start(); err != nil {
		return err
	}
	d.mu.Lock()
	d.workerCmd = cmd
	d.workerPID = cmd.Process.Pid
	d.state = workerRunning
	d.stopRequested = false
	d.mu.Unlock()
	go d.superviseWorker(cmd)
	return nil
}

// superviseWorker：等待 worker 退出；非显式停止则自动重启。
func (d *daemon) superviseWorker(cmd *exec.Cmd) {
	err := cmd.Wait()
	d.mu.Lock()
	current := d.workerCmd == cmd
	d.workerCmd = nil
	d.workerPID = 0
	if !d.stopRequested && current && d.state != workerStopped {
		// 未收到显式 stop：自动重启
		d.mu.Unlock()
		time.Sleep(500 * time.Millisecond)
		self, _ := os.Executable()
		if rErr := d.startWorker(self); rErr != nil {
			d.mu.Lock()
			d.state = workerStopped
			_ = err
			d.mu.Unlock()
		}
		return
	}
	d.mu.Unlock()
	_ = err
}

// stopWorker：显式停止 worker（保留 daemon）。
func (d *daemon) stopWorker() bool {
	d.mu.Lock()
	if d.workerCmd != nil && d.workerCmd.Process != nil {
		// 先 SIGTERM，随后 SIGKILL 兜底
		_ = d.workerCmd.Process.Signal(syscall.SIGTERM)
		go func(p *os.Process, cmd *exec.Cmd) {
			done := make(chan struct{})
			go func() { _ = cmd.Wait(); close(done) }()
			select {
			case <-done:
			case <-time.After(2 * time.Second):
				_ = p.Kill()
			}
		}(d.workerCmd.Process, d.workerCmd)
	}
	d.state = workerStopped
	d.stopRequested = true
	d.workerPID = 0
	d.mu.Unlock()
	return true
}

// serveWS：daemon 的命令服务，复用帧协议。
func (d *daemon) serveWS(conn *websocket.Conn) error {
	return serveReaderLoop(func() ([]byte, error) {
		mt, data, err := conn.ReadMessage()
		if err != nil {
			return nil, err
		}
		if mt != websocket.BinaryMessage && mt != websocket.TextMessage {
			return nil, fmt.Errorf("unexpected ws message type %d", mt)
		}
		return unwrapWSPayload(data), nil
	}, func(frame []byte) error {
		var req request
		if err := json.Unmarshal(frame, &req); err != nil {
			q := "invalid json"
			return d.writeResp(response{ID: "", OK: false, Error: q})
		}
		if strings.TrimSpace(req.Method) == "" {
			return nil
		}
		if req.Token != d.cfg.token {
			return d.writeResp(response{ID: req.ID, OK: false, Error: "unauthorized"})
		}
		return d.handleDaemonRPC(req)
	})
}

func serveReaderLoop(readFn func() ([]byte, error), handleFn func([]byte) error) error {
	for {
		frame, err := readFn()
		if err != nil {
			return err
		}
		if err := handleFn(frame); err != nil {
			return err
		}
	}
}

func (d *daemon) writeResp(resp response) error {
	b, err := json.Marshal(resp)
	if err != nil {
		return err
	}
	return d.frames.WriteFrame(b)
}

func (d *daemon) handleDaemonRPC(req request) error {
	switch req.Method {
	case "daemon_status":
		d.mu.Lock()
		st := daemonStatus{
			Daemon:  "alive",
			AgentID: d.daemonAgentID,
			Worker:  workerStatusDetail{State: d.state, PID: d.workerPID},
		}
		d.mu.Unlock()
		return d.writeResp(response{ID: req.ID, OK: true, Result: st})
	case "daemon_stop":
		d.stopWorker()
		return d.writeResp(response{ID: req.ID, OK: true, Result: map[string]string{"worker": "stopped"}})
	case "daemon_start":
		d.mu.Lock()
		already := d.workerCmd != nil && d.state == workerRunning
		d.mu.Unlock()
		if already {
			return d.writeResp(response{ID: req.ID, OK: true, Result: map[string]string{"worker": "already_running"}})
		}
		self, err := os.Executable()
		if err != nil {
			return d.writeResp(response{ID: req.ID, OK: false, Error: err.Error()})
		}
		if err := d.startWorker(self); err != nil {
			return d.writeResp(response{ID: req.ID, OK: false, Error: err.Error()})
		}
		return d.writeResp(response{ID: req.ID, OK: true, Result: map[string]string{"worker": "started"}})
	case "daemon_restart":
		d.stopWorker()
		self, err := os.Executable()
		if err != nil {
			return d.writeResp(response{ID: req.ID, OK: false, Error: err.Error()})
		}
		time.Sleep(200 * time.Millisecond)
		if err := d.startWorker(self); err != nil {
			return d.writeResp(response{ID: req.ID, OK: false, Error: err.Error()})
		}
		return d.writeResp(response{ID: req.ID, OK: true, Result: map[string]string{"worker": "restarted"}})
	case "ping":
		return d.writeResp(response{ID: req.ID, OK: true, Result: map[string]string{"pong": "daemon", "agentId": d.daemonAgentID}})
	default:
		return d.writeResp(response{ID: req.ID, OK: false, Error: "unknown method"})
	}
}
