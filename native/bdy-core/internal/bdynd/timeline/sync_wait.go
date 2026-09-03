package timeline

import (
	"encoding/json"
	"os"
	"path/filepath"
	"time"
)

const (
	SyncWaitFileName = "sync-wait.json"

	WaitMissingCredentials = "missing_credentials"
	WaitExpired            = "expired"
	WaitUploadError        = "upload_error"
)

// PendingSync is one locally durable snapshot that has not been uploaded.
type PendingSync struct {
	CommitID  string   `json:"commitId"`
	BlockID   string   `json:"blockId"`
	Branch    string   `json:"branch"`
	ObjectIDs []string `json:"objectIds,omitempty"`
}

// SyncWait is the exception-wait record (file, not a new SQLite table).
type SyncWait struct {
	Reason   string        `json:"reason"`
	Message  string        `json:"message,omitempty"`
	SinceMs  int64         `json:"sinceMs"`
	Pending  []PendingSync `json:"pending"`
	RemoteRoot string      `json:"remoteRoot,omitempty"`
}

func (l Layout) SyncWaitPath() string {
	return filepath.Join(l.Root, SyncWaitFileName)
}

func LoadSyncWait(l Layout) (SyncWait, error) {
	data, err := os.ReadFile(l.SyncWaitPath())
	if os.IsNotExist(err) {
		return SyncWait{}, nil
	}
	if err != nil {
		return SyncWait{}, err
	}
	var w SyncWait
	if err := json.Unmarshal(data, &w); err != nil {
		return SyncWait{}, err
	}
	if w.Pending == nil {
		w.Pending = []PendingSync{}
	}
	return w, nil
}

func SaveSyncWait(l Layout, w SyncWait) error {
	if err := os.MkdirAll(l.Root, 0o755); err != nil {
		return err
	}
	if len(w.Pending) == 0 {
		_ = os.Remove(l.SyncWaitPath())
		return nil
	}
	if w.SinceMs == 0 {
		w.SinceMs = time.Now().UnixMilli()
	}
	data, err := json.MarshalIndent(w, "", "  ")
	if err != nil {
		return err
	}
	return os.WriteFile(l.SyncWaitPath(), append(data, '\n'), 0o644)
}

func EnqueuePending(l Layout, item PendingSync, reason, message, remoteRoot string) error {
	w, err := LoadSyncWait(l)
	if err != nil {
		return err
	}
	for i, p := range w.Pending {
		if p.CommitID == item.CommitID {
			w.Pending[i] = item
			w.Reason = reason
			w.Message = message
			w.RemoteRoot = remoteRoot
			return SaveSyncWait(l, w)
		}
	}
	if w.SinceMs == 0 {
		w.SinceMs = time.Now().UnixMilli()
	}
	w.Pending = append(w.Pending, item)
	w.Reason = reason
	w.Message = message
	w.RemoteRoot = remoteRoot
	return SaveSyncWait(l, w)
}

func RemovePending(l Layout, commitID string) error {
	w, err := LoadSyncWait(l)
	if err != nil {
		return err
	}
	out := w.Pending[:0]
	for _, p := range w.Pending {
		if p.CommitID != commitID {
			out = append(out, p)
		}
	}
	w.Pending = out
	if len(w.Pending) == 0 {
		w.Reason = ""
		w.Message = ""
		w.SinceMs = 0
	}
	return SaveSyncWait(l, w)
}
