package timeline

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"os"
	"strings"
	"time"
)

type contextKey string

const requestIDKey contextKey = "bdynd-timeline-request-id"

// WithRequestID attaches a stable operation id to a context so long-running
// upload, restore, repack, and prune steps can be correlated in logs.
func WithRequestID(ctx context.Context, requestID string) context.Context {
	requestID = strings.TrimSpace(requestID)
	if requestID == "" {
		return ctx
	}
	return context.WithValue(ctx, requestIDKey, requestID)
}

func RequestID(ctx context.Context) string {
	requestID, _ := ctx.Value(requestIDKey).(string)
	return requestID
}

type LogLevel string

const (
	LevelInfo  LogLevel = "info"
	LevelWarn  LogLevel = "warn"
	LevelError LogLevel = "error"
)

// SafeLogFields is a strict allowlist for bdy-core diagnostics. It excludes
// paths, request bodies, credentials, conversation payloads and file contents.
type SafeLogFields struct {
	RootID      string
	RemoteID    string
	Phase       string
	Outcome     string
	ErrorCode   string
	ErrorKind   string
	RequestID   string
	HTTPStatus  int
	Attempt     int
	NextRetryMs int64
	Size        int64
	Part        int
	Parts       int
	HasUploadID *bool
	MS          int64
	Origin      string
	Imported    int
	BackupOnce  *bool
}

type LogEvent struct {
	Time      time.Time
	Level     LogLevel
	RequestID string
	Op        string
	BlockID   string
	Message   string
	Fields    SafeLogFields
}

type Logger interface {
	Log(ctx context.Context, event LogEvent)
}

type NopLogger struct{}

func (NopLogger) Log(context.Context, LogEvent) {}

type TextLogger struct {
	Out io.Writer
	Now func() time.Time
}

func (l TextLogger) Log(ctx context.Context, event LogEvent) {
	if l.Out == nil {
		return
	}
	if event.Time.IsZero() {
		if l.Now != nil {
			event.Time = l.Now()
		} else {
			event.Time = time.Now().UTC()
		}
	}
	if event.Level == "" {
		event.Level = LevelInfo
	}
	if event.RequestID == "" {
		event.RequestID = RequestID(ctx)
	}
	parts := []string{
		event.Time.UTC().Format(time.RFC3339),
		"level=" + string(event.Level),
	}
	if event.RequestID != "" {
		parts = append(parts, "request_id="+quoteLogValue(event.RequestID))
	}
	if event.Op != "" {
		parts = append(parts, "op="+quoteLogValue(event.Op))
	}
	if event.BlockID != "" {
		parts = append(parts, "block_id="+quoteLogValue(event.BlockID))
	}
	if event.Message != "" {
		parts = append(parts, "msg="+quoteLogValue(event.Message))
	}
	_, _ = fmt.Fprintln(l.Out, strings.Join(parts, " "))
}

// JSONLogger emits one pino-compatible JSON object per line on stderr so
// agent-service can ingest bdy-core into @waw/logger (layer/detail/event/requestId).
type JSONLogger struct {
	Out     io.Writer
	Service string
	Module  string
	Now     func() time.Time
}

func DefaultJSONLogger(module string) JSONLogger {
	return JSONLogger{Out: os.Stderr, Service: "bdy-core", Module: module}
}

func (l JSONLogger) Log(ctx context.Context, event LogEvent) {
	if l.Out == nil {
		return
	}
	if event.Time.IsZero() {
		if l.Now != nil {
			event.Time = l.Now()
		} else {
			event.Time = time.Now().UTC()
		}
	}
	if event.Level == "" {
		event.Level = LevelInfo
	}
	if event.RequestID == "" {
		event.RequestID = RequestID(ctx)
	}
	service := l.Service
	if service == "" {
		service = "bdy-core"
	}
	module := l.Module
	if module == "" {
		module = "timeline"
	}
	eventName := "bdy-core.log"
	if event.Op != "" {
		eventName = "bdy-core." + event.Op
	}
	rec := map[string]any{
		"level":   pinoLevel(event.Level),
		"time":    event.Time.UnixMilli(),
		"service": service,
		"module":  module,
		"layer":   "remote",
		"detail":  "basic",
		"event":   eventName,
		"msg":     event.Message,
	}
	if event.RequestID != "" {
		rec["requestId"] = event.RequestID
	}
	if event.Op != "" {
		rec["op"] = event.Op
	}
	if event.BlockID != "" {
		rec["blockId"] = event.BlockID
	}
	if event.Fields.RootID != "" {
		rec["rootId"] = event.Fields.RootID
	}
	if event.Fields.RemoteID != "" {
		rec["remoteId"] = event.Fields.RemoteID
	}
	if event.Fields.Phase != "" {
		rec["phase"] = event.Fields.Phase
	}
	if event.Fields.Outcome != "" {
		rec["outcome"] = event.Fields.Outcome
	}
	if event.Fields.ErrorCode != "" {
		rec["errorCode"] = event.Fields.ErrorCode
	}
	if event.Fields.ErrorKind != "" {
		rec["errorKind"] = event.Fields.ErrorKind
	}
	if event.Fields.RequestID != "" {
		rec["providerRequestId"] = event.Fields.RequestID
	}
	if event.Fields.HTTPStatus > 0 {
		rec["httpStatus"] = event.Fields.HTTPStatus
	}
	if event.Fields.Attempt > 0 {
		rec["attempt"] = event.Fields.Attempt
	}
	if event.Fields.NextRetryMs > 0 {
		rec["nextRetryMs"] = event.Fields.NextRetryMs
	}
	if event.Fields.Size > 0 {
		rec["size"] = event.Fields.Size
	}
	if event.Fields.Part > 0 {
		rec["part"] = event.Fields.Part
	}
	if event.Fields.Parts > 0 {
		rec["parts"] = event.Fields.Parts
	}
	if event.Fields.HasUploadID != nil {
		rec["hasUploadId"] = *event.Fields.HasUploadID
	}
	if event.Fields.MS > 0 {
		rec["ms"] = event.Fields.MS
	}
	if event.Fields.Origin != "" {
		rec["origin"] = event.Fields.Origin
		rec["imported"] = event.Fields.Imported
	}
	if event.Fields.BackupOnce != nil {
		rec["backupOnce"] = *event.Fields.BackupOnce
	}
	enc := json.NewEncoder(l.Out)
	_ = enc.Encode(rec)
}

func pinoLevel(level LogLevel) int {
	switch level {
	case LevelWarn:
		return 40
	case LevelError:
		return 50
	default:
		return 30
	}
}

func quoteLogValue(value string) string {
	if value == "" {
		return "\"\""
	}
	if strings.IndexFunc(value, func(r rune) bool {
		return r == ' ' || r == '\t' || r == '\n' || r == '\r' || r == '"'
	}) < 0 {
		return value
	}
	return fmt.Sprintf("%q", value)
}
