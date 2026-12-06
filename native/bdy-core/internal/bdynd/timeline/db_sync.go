package timeline

import (
	"bufio"
	"database/sql"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"time"
)

const (
	WaitMissingCredentials = "missing_credentials"
	WaitExpired            = "expired"
	WaitUploadError        = "upload_error"
	legacySyncWaitFileName = "sync-wait.json"
	legacyAuditDirName     = "audit"
)

// SyncDiagnostic is the safe, persisted explanation for one failed remote
// operation. It intentionally excludes paths, request URLs, response bodies and
// credentials; those may contain tokens or other sensitive data.
type SyncDiagnostic struct {
	Stage      string `json:"stage"`
	Provider   string `json:"provider,omitempty"`
	ErrorKind  string `json:"errorKind,omitempty"`
	ErrorCode  string `json:"errorCode,omitempty"`
	HTTPStatus int    `json:"httpStatus,omitempty"`
	RequestID  string `json:"requestId,omitempty"`
	Message    string `json:"message,omitempty"`
}

// PendingSync is one locally durable snapshot upload task.
type PendingSync struct {
	CommitID  string   `json:"commitId"`
	BlockID   string   `json:"blockId"`
	Branch    string   `json:"branch"`
	ObjectIDs []string `json:"objectIds,omitempty"`
	RequestID string   `json:"requestId,omitempty"`

	Attempts    int                     `json:"attempts,omitempty"`
	LastError   string                  `json:"lastError,omitempty"`
	Diagnostic  *SyncDiagnostic         `json:"diagnostic,omitempty"`
	NextRetryMs int64                   `json:"nextRetryMs,omitempty"`
	Uploads     map[string]UploadResume `json:"uploads,omitempty"`
}

// SyncWait is the reconstructed queue view used by status/flush RPCs.
type SyncWait struct {
	Reason     string        `json:"reason"`
	Message    string        `json:"message,omitempty"`
	SinceMs    int64         `json:"sinceMs"`
	Pending    []PendingSync `json:"pending"`
	RemoteRoot string        `json:"remoteRoot,omitempty"`
}

// SyncAuditEvent is one durable synchronization transition stored in SQLite.
type SyncAuditEvent struct {
	Version     int             `json:"version"`
	TimeMs      int64           `json:"timeMs"`
	CommitID    string          `json:"commitId"`
	BlockID     string          `json:"blockId,omitempty"`
	ObjectID    string          `json:"objectId,omitempty"`
	Stage       string          `json:"stage"`
	Outcome     string          `json:"outcome"`
	Attempt     int             `json:"attempt,omitempty"`
	HasUploadID *bool           `json:"hasUploadId,omitempty"`
	Diagnostic  *SyncDiagnostic `json:"diagnostic,omitempty"`
}

func (db *DB) LoadSyncWait() (SyncWait, error) {
	var w SyncWait
	err := db.sql.QueryRow(`SELECT reason, message, since_ms, remote_root FROM sync_meta WHERE id=1`).Scan(&w.Reason, &w.Message, &w.SinceMs, &w.RemoteRoot)
	if err == sql.ErrNoRows {
		w.Pending = []PendingSync{}
		return w, nil
	}
	if err != nil {
		return SyncWait{}, err
	}
	rows, err := db.sql.Query(`SELECT commit_id, block_id, branch, object_ids_json, request_id, attempts, last_error, diagnostic_json, next_retry_ms, uploads_json FROM sync_pending ORDER BY queued_at_ms ASC, commit_id ASC`)
	if err != nil {
		return SyncWait{}, err
	}
	defer rows.Close()
	for rows.Next() {
		item, err := scanPending(rows)
		if err != nil {
			return SyncWait{}, err
		}
		w.Pending = append(w.Pending, item)
	}
	if w.Pending == nil {
		w.Pending = []PendingSync{}
	}
	return w, rows.Err()
}

func (db *DB) EnqueuePending(item PendingSync, reason, message, remoteRoot string) error {
	if strings.TrimSpace(item.CommitID) == "" {
		return fmt.Errorf("pending commit id is required")
	}
	existing, err := db.pendingByCommit(item.CommitID)
	if err != nil {
		return err
	}
	if existing != nil {
		if item.Attempts == 0 {
			item.Attempts = existing.Attempts
		}
		if item.LastError == "" {
			item.LastError = existing.LastError
		}
		if item.Diagnostic == nil {
			item.Diagnostic = existing.Diagnostic
		}
		if item.NextRetryMs == 0 {
			item.NextRetryMs = existing.NextRetryMs
		}
		if item.Uploads == nil {
			item.Uploads = existing.Uploads
		}
		if item.RequestID == "" {
			item.RequestID = existing.RequestID
		}
	}
	objectIDs, err := json.Marshal(item.ObjectIDs)
	if err != nil {
		return err
	}
	if item.ObjectIDs == nil {
		objectIDs = []byte("[]")
	}
	uploads, err := json.Marshal(item.Uploads)
	if err != nil {
		return err
	}
	if item.Uploads == nil {
		uploads = []byte("{}")
	}
	diagnostic, err := marshalDiagnostic(item.Diagnostic)
	if err != nil {
		return err
	}
	queuedAt := time.Now().UnixMilli()
	_, err = db.sql.Exec(
		`INSERT INTO sync_pending (commit_id, block_id, branch, object_ids_json, request_id, attempts, last_error, diagnostic_json, next_retry_ms, uploads_json, queued_at_ms)
		 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
		 ON CONFLICT(commit_id) DO UPDATE SET
		   block_id=excluded.block_id, branch=excluded.branch, object_ids_json=excluded.object_ids_json,
		   request_id=excluded.request_id, attempts=excluded.attempts, last_error=excluded.last_error,
		   diagnostic_json=excluded.diagnostic_json, next_retry_ms=excluded.next_retry_ms, uploads_json=excluded.uploads_json`,
		item.CommitID, item.BlockID, item.Branch, string(objectIDs), item.RequestID, item.Attempts, item.LastError, diagnostic, item.NextRetryMs, string(uploads), queuedAt,
	)
	if err != nil {
		return err
	}
	return db.touchSyncMeta(reason, message, remoteRoot, false)
}

func (db *DB) RemovePending(commitID string) error {
	if _, err := db.sql.Exec(`DELETE FROM sync_pending WHERE commit_id=?`, commitID); err != nil {
		return err
	}
	var remaining int
	if err := db.sql.QueryRow(`SELECT COUNT(*) FROM sync_pending`).Scan(&remaining); err != nil {
		return err
	}
	if remaining == 0 {
		return db.touchSyncMeta("", "", "", true)
	}
	return nil
}

func (db *DB) UpdatePendingUpload(commitID, remotePath string, state UploadResume) error {
	item, err := db.pendingByCommit(commitID)
	if err != nil || item == nil {
		return err
	}
	if item.Uploads == nil {
		item.Uploads = map[string]UploadResume{}
	}
	item.Uploads[remotePath] = state
	uploads, err := json.Marshal(item.Uploads)
	if err != nil {
		return err
	}
	_, err = db.sql.Exec(`UPDATE sync_pending SET uploads_json=? WHERE commit_id=?`, string(uploads), commitID)
	return err
}

// DeletePendingUpload removes a completed upload session entry from uploads_json
// so the persisted map never grows unbounded across large object batches.
func (db *DB) DeletePendingUpload(commitID, remotePath string) error {
	item, err := db.pendingByCommit(commitID)
	if err != nil || item == nil || len(item.Uploads) == 0 {
		return err
	}
	if _, ok := item.Uploads[remotePath]; !ok {
		return nil
	}
	delete(item.Uploads, remotePath)
	uploads, err := json.Marshal(item.Uploads)
	if err != nil {
		return err
	}
	_, err = db.sql.Exec(`UPDATE sync_pending SET uploads_json=? WHERE commit_id=?`, string(uploads), commitID)
	return err
}

// DedupeObjectIDs returns unique non-empty object IDs preserving first-seen order.
func DedupeObjectIDs(oids []string) []string {
	if len(oids) == 0 {
		return nil
	}
	seen := make(map[string]struct{}, len(oids))
	out := make([]string, 0, len(oids))
	for _, oid := range oids {
		if oid == "" {
			continue
		}
		if _, ok := seen[oid]; ok {
			continue
		}
		seen[oid] = struct{}{}
		out = append(out, oid)
	}
	return out
}

// FilterUnsyncedObjects deduplicates oids and returns only those not yet
// recorded as synchronized under remoteRoot.
func (db *DB) FilterUnsyncedObjects(remoteRoot string, oids []string) ([]string, error) {
	unique := DedupeObjectIDs(oids)
	if len(unique) == 0 || strings.TrimSpace(remoteRoot) == "" {
		return unique, nil
	}
	synced := make(map[string]struct{}, len(unique))
	const batchSize = 500
	for start := 0; start < len(unique); start += batchSize {
		end := start + batchSize
		if end > len(unique) {
			end = len(unique)
		}
		batch := unique[start:end]
		placeholders := strings.Repeat("?,", len(batch))
		placeholders = placeholders[:len(placeholders)-1]
		args := make([]any, 0, len(batch)+1)
		args = append(args, remoteRoot)
		for _, oid := range batch {
			args = append(args, oid)
		}
		rows, err := db.sql.Query(
			`SELECT oid FROM remote_synced_objects WHERE remote_root=? AND oid IN (`+placeholders+`)`,
			args...,
		)
		if err != nil {
			return nil, err
		}
		for rows.Next() {
			var oid string
			if err := rows.Scan(&oid); err != nil {
				_ = rows.Close()
				return nil, err
			}
			synced[oid] = struct{}{}
		}
		if err := rows.Err(); err != nil {
			_ = rows.Close()
			return nil, err
		}
		_ = rows.Close()
	}
	if len(synced) == 0 {
		return unique, nil
	}
	out := make([]string, 0, len(unique)-len(synced))
	for _, oid := range unique {
		if _, ok := synced[oid]; !ok {
			out = append(out, oid)
		}
	}
	return out, nil
}

// IsRemoteObjectSynced reports whether oid is already recorded under remoteRoot.
func (db *DB) IsRemoteObjectSynced(remoteRoot, oid string) (bool, error) {
	if strings.TrimSpace(remoteRoot) == "" || strings.TrimSpace(oid) == "" {
		return false, nil
	}
	var exists int
	err := db.sql.QueryRow(
		`SELECT 1 FROM remote_synced_objects WHERE remote_root=? AND oid=? LIMIT 1`,
		remoteRoot, oid,
	).Scan(&exists)
	if err == sql.ErrNoRows {
		return false, nil
	}
	if err != nil {
		return false, err
	}
	return true, nil
}

// MarkRemoteObjectSynced records that oid has been durably stored under remoteRoot.
func (db *DB) MarkRemoteObjectSynced(remoteRoot, oid string) error {
	if strings.TrimSpace(remoteRoot) == "" || strings.TrimSpace(oid) == "" {
		return nil
	}
	_, err := db.sql.Exec(
		`INSERT INTO remote_synced_objects (remote_root, oid, synced_at_ms)
		 VALUES (?, ?, ?)
		 ON CONFLICT(remote_root, oid) DO UPDATE SET synced_at_ms=excluded.synced_at_ms`,
		remoteRoot, oid, time.Now().UnixMilli(),
	)
	return err
}

// MarkRemoteObjectsSynced records a batch of synchronized object IDs in one transaction.
func (db *DB) MarkRemoteObjectsSynced(remoteRoot string, oids []string) error {
	unique := DedupeObjectIDs(oids)
	if strings.TrimSpace(remoteRoot) == "" || len(unique) == 0 {
		return nil
	}
	tx, err := db.sql.Begin()
	if err != nil {
		return err
	}
	stmt, err := tx.Prepare(
		`INSERT INTO remote_synced_objects (remote_root, oid, synced_at_ms)
		 VALUES (?, ?, ?)
		 ON CONFLICT(remote_root, oid) DO UPDATE SET synced_at_ms=excluded.synced_at_ms`,
	)
	if err != nil {
		_ = tx.Rollback()
		return err
	}
	now := time.Now().UnixMilli()
	for _, oid := range unique {
		if _, err := stmt.Exec(remoteRoot, oid, now); err != nil {
			_ = stmt.Close()
			_ = tx.Rollback()
			return err
		}
	}
	if err := stmt.Close(); err != nil {
		_ = tx.Rollback()
		return err
	}
	return tx.Commit()
}

func (db *DB) AppendSyncAudit(event SyncAuditEvent) error {
	if strings.TrimSpace(event.CommitID) == "" || strings.TrimSpace(event.Stage) == "" || strings.TrimSpace(event.Outcome) == "" {
		return fmt.Errorf("audit commit, stage and outcome are required")
	}
	if event.Version == 0 {
		event.Version = 1
	}
	if event.TimeMs == 0 {
		event.TimeMs = time.Now().UnixMilli()
	}
	diagnostic, err := marshalDiagnostic(event.Diagnostic)
	if err != nil {
		return err
	}
	var hasUpload any
	if event.HasUploadID != nil {
		if *event.HasUploadID {
			hasUpload = 1
		} else {
			hasUpload = 0
		}
	}
	_, err = db.sql.Exec(
		`INSERT INTO sync_audit (commit_id, time_ms, version, block_id, object_id, stage, outcome, attempt, has_upload_id, diagnostic_json)
		 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
		event.CommitID, event.TimeMs, event.Version, event.BlockID, event.ObjectID, event.Stage, event.Outcome, event.Attempt, hasUpload, diagnostic,
	)
	return err
}

func (db *DB) ReadSyncAudit(commitID string) ([]SyncAuditEvent, error) {
	rows, err := db.sql.Query(
		`SELECT time_ms, version, block_id, object_id, stage, outcome, attempt, has_upload_id, diagnostic_json
		 FROM sync_audit WHERE commit_id=? ORDER BY time_ms ASC, id ASC`, commitID,
	)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []SyncAuditEvent
	for rows.Next() {
		var event SyncAuditEvent
		var hasUpload sql.NullInt64
		var diagnostic string
		if err := rows.Scan(&event.TimeMs, &event.Version, &event.BlockID, &event.ObjectID, &event.Stage, &event.Outcome, &event.Attempt, &hasUpload, &diagnostic); err != nil {
			return nil, err
		}
		event.CommitID = commitID
		if hasUpload.Valid {
			v := hasUpload.Int64 != 0
			event.HasUploadID = &v
		}
		if diagnostic != "" {
			var d SyncDiagnostic
			if err := json.Unmarshal([]byte(diagnostic), &d); err == nil {
				event.Diagnostic = &d
			}
		}
		out = append(out, event)
	}
	if out == nil {
		out = []SyncAuditEvent{}
	}
	return out, rows.Err()
}

func (db *DB) ImportLegacySyncFiles(layout Layout) error {
	if err := db.importLegacyWaitFile(layout); err != nil {
		return err
	}
	return db.importLegacyAuditDir(layout)
}

func (db *DB) importLegacyWaitFile(layout Layout) error {
	path := filepath.Join(layout.Root, legacySyncWaitFileName)
	data, err := os.ReadFile(path)
	if os.IsNotExist(err) {
		return nil
	}
	if err != nil {
		return err
	}
	var w SyncWait
	if err := json.Unmarshal(data, &w); err != nil {
		return fmt.Errorf("import legacy sync-wait: %w", err)
	}
	for _, item := range w.Pending {
		if err := db.EnqueuePending(item, w.Reason, w.Message, w.RemoteRoot); err != nil {
			return err
		}
	}
	if len(w.Pending) == 0 && (w.Reason != "" || w.Message != "" || w.RemoteRoot != "") {
		if err := db.touchSyncMeta(w.Reason, w.Message, w.RemoteRoot, false); err != nil {
			return err
		}
	}
	return os.Remove(path)
}

func (db *DB) importLegacyAuditDir(layout Layout) error {
	dir := filepath.Join(layout.Root, legacyAuditDirName)
	entries, err := os.ReadDir(dir)
	if os.IsNotExist(err) {
		return nil
	}
	if err != nil {
		return err
	}
	for _, entry := range entries {
		if entry.IsDir() || !strings.HasSuffix(entry.Name(), ".jsonl") {
			continue
		}
		if err := db.importLegacyAuditFile(filepath.Join(dir, entry.Name())); err != nil {
			return err
		}
		if err := os.Remove(filepath.Join(dir, entry.Name())); err != nil {
			return err
		}
	}
	_ = os.Remove(dir)
	return nil
}

func (db *DB) importLegacyAuditFile(path string) error {
	file, err := os.Open(path)
	if err != nil {
		return err
	}
	defer file.Close()
	scanner := bufio.NewScanner(file)
	scanner.Buffer(make([]byte, 1024), 64<<10)
	for scanner.Scan() {
		line := strings.TrimSpace(scanner.Text())
		if line == "" {
			continue
		}
		var event SyncAuditEvent
		if err := json.Unmarshal([]byte(line), &event); err != nil {
			continue
		}
		if err := db.AppendSyncAudit(event); err != nil {
			return err
		}
	}
	return scanner.Err()
}

func (db *DB) pendingByCommit(commitID string) (*PendingSync, error) {
	row := db.sql.QueryRow(`SELECT commit_id, block_id, branch, object_ids_json, request_id, attempts, last_error, diagnostic_json, next_retry_ms, uploads_json FROM sync_pending WHERE commit_id=?`, commitID)
	item, err := scanPending(row)
	if err == sql.ErrNoRows {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	return &item, nil
}

func (db *DB) touchSyncMeta(reason, message, remoteRoot string, clear bool) error {
	if clear {
		_, err := db.sql.Exec(`UPDATE sync_meta SET reason='', message='', since_ms=0, remote_root='' WHERE id=1`)
		return err
	}
	_, err := db.sql.Exec(
		`UPDATE sync_meta SET reason=?, message=?, remote_root=?, since_ms=CASE WHEN since_ms=0 THEN ? ELSE since_ms END WHERE id=1`,
		reason, message, remoteRoot, time.Now().UnixMilli(),
	)
	return err
}

type pendingRow interface {
	Scan(dest ...any) error
}

func scanPending(row pendingRow) (PendingSync, error) {
	var item PendingSync
	var objectIDs, diagnostic, uploads string
	if err := row.Scan(&item.CommitID, &item.BlockID, &item.Branch, &objectIDs, &item.RequestID, &item.Attempts, &item.LastError, &diagnostic, &item.NextRetryMs, &uploads); err != nil {
		return PendingSync{}, err
	}
	if objectIDs != "" {
		_ = json.Unmarshal([]byte(objectIDs), &item.ObjectIDs)
	}
	if diagnostic != "" {
		var d SyncDiagnostic
		if err := json.Unmarshal([]byte(diagnostic), &d); err == nil {
			item.Diagnostic = &d
		}
	}
	if uploads != "" && uploads != "{}" {
		_ = json.Unmarshal([]byte(uploads), &item.Uploads)
	}
	return item, nil
}

func marshalDiagnostic(d *SyncDiagnostic) (string, error) {
	if d == nil {
		return "", nil
	}
	raw, err := json.Marshal(d)
	if err != nil {
		return "", err
	}
	return string(raw), nil
}
