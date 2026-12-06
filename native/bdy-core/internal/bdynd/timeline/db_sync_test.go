package timeline

import (
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"testing"
	"time"
)

func TestSyncQueueAndAuditLiveInSQLite(t *testing.T) {
	dir := t.TempDir()
	db, err := OpenDB(filepath.Join(dir, "index.sqlite"))
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()

	item := PendingSync{CommitID: "c1", BlockID: "node-c1", Branch: "main", ObjectIDs: []string{"sha256:o1"}}
	if err := db.EnqueuePending(item, WaitExpired, "token expired", AppRepoRoot("p")); err != nil {
		t.Fatal(err)
	}
	if err := db.EnqueuePending(PendingSync{CommitID: "c2", BlockID: "node-c2", Branch: "main"}, WaitExpired, "token expired", AppRepoRoot("p")); err != nil {
		t.Fatal(err)
	}
	if err := db.RemovePending("c1"); err != nil {
		t.Fatal(err)
	}
	w, err := db.LoadSyncWait()
	if err != nil {
		t.Fatal(err)
	}
	if len(w.Pending) != 1 || w.Pending[0].CommitID != "c2" || w.Reason != WaitExpired {
		t.Fatalf("%+v", w)
	}
	if err := db.RemovePending("c2"); err != nil {
		t.Fatal(err)
	}
	w, err = db.LoadSyncWait()
	if err != nil || len(w.Pending) != 0 || w.Reason != "" {
		t.Fatalf("%+v err=%v", w, err)
	}

	first := SyncAuditEvent{CommitID: "c2", Stage: "content_object_upload", Outcome: "start", ObjectID: "sha256:object-a", TimeMs: 20}
	hasID := true
	second := SyncAuditEvent{
		CommitID: "c2", Stage: "content_object_upload", Outcome: "failed", TimeMs: 10, HasUploadID: &hasID,
		Diagnostic: &SyncDiagnostic{Provider: "baidu", ErrorKind: "errno", ErrorCode: "-9", RequestID: "req-safe"},
	}
	if err := db.AppendSyncAudit(first); err != nil {
		t.Fatal(err)
	}
	if err := db.AppendSyncAudit(second); err != nil {
		t.Fatal(err)
	}
	events, err := db.ReadSyncAudit("c2")
	if err != nil {
		t.Fatal(err)
	}
	if len(events) != 2 || events[0].TimeMs != 10 || events[1].Stage != "content_object_upload" {
		t.Fatalf("events=%#v", events)
	}
	if events[0].HasUploadID == nil || !*events[0].HasUploadID || events[0].Diagnostic == nil || events[0].Diagnostic.RequestID != "req-safe" {
		t.Fatalf("diagnostic=%#v", events[0])
	}
	missing, err := db.ReadSyncAudit("missing")
	if err != nil || len(missing) != 0 {
		t.Fatalf("missing=%#v err=%v", missing, err)
	}
	if err := db.AppendSyncAudit(SyncAuditEvent{CommitID: "c"}); err == nil {
		t.Fatal("expected incomplete audit event to be rejected")
	}
}

func TestOpenDBEnablesWAL(t *testing.T) {
	db, err := OpenDB(filepath.Join(t.TempDir(), "index.sqlite"))
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	var mode string
	if err := db.sql.QueryRow(`PRAGMA journal_mode`).Scan(&mode); err != nil {
		t.Fatal(err)
	}
	if mode != "wal" {
		t.Fatalf("journal_mode=%s", mode)
	}
}

func TestImportLegacyWaitAndAuditFiles(t *testing.T) {
	root := t.TempDir()
	layout := NewLayout(root)
	if err := os.MkdirAll(layout.AuditDir(), 0o755); err != nil {
		t.Fatal(err)
	}
	wait := SyncWait{
		Reason: WaitUploadError, Message: "permission denied", RemoteRoot: AppRepoRoot("p"),
		Pending: []PendingSync{{CommitID: "legacy", BlockID: "node-legacy", Branch: "main"}},
	}
	raw, _ := json.Marshal(wait)
	if err := os.WriteFile(filepath.Join(root, legacySyncWaitFileName), raw, 0o644); err != nil {
		t.Fatal(err)
	}
	event, _ := json.Marshal(SyncAuditEvent{CommitID: "legacy", Stage: "local_snapshot_queued", Outcome: "done", TimeMs: 1})
	if err := os.WriteFile(filepath.Join(layout.AuditDir(), "old.jsonl"), append(event, '\n'), 0o644); err != nil {
		t.Fatal(err)
	}

	store, err := NewStore(filepath.Join(root, "index.sqlite"), layout, RemoteLayout{}, nil, DefaultConfig())
	if err != nil {
		t.Fatal(err)
	}
	defer store.Close()
	w, err := store.LoadSyncWait()
	if err != nil || len(w.Pending) != 1 || w.Pending[0].CommitID != "legacy" {
		t.Fatalf("%+v err=%v", w, err)
	}
	events, err := store.ReadSyncAudit("legacy")
	if err != nil || len(events) != 1 || events[0].Stage != "local_snapshot_queued" {
		t.Fatalf("%#v err=%v", events, err)
	}
	if _, err := os.Stat(filepath.Join(root, legacySyncWaitFileName)); !os.IsNotExist(err) {
		t.Fatalf("legacy wait file should be removed: %v", err)
	}
}

func TestFrozenV1DatabaseStillGetsGitColumnsAndSyncTables(t *testing.T) {
	path := filepath.Join(t.TempDir(), "frozen.sqlite")
	legacy, err := OpenDB(path)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := legacy.sql.Exec(`DELETE FROM timeline_schema`); err != nil {
		t.Fatal(err)
	}
	if _, err := legacy.sql.Exec(`INSERT INTO timeline_schema (version) VALUES (1)`); err != nil {
		t.Fatal(err)
	}
	legacy.Close()

	db, err := OpenDB(path)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	if err := db.EnqueuePending(PendingSync{CommitID: "n1", BlockID: "node-n1"}, "queued", "ok", ""); err != nil {
		t.Fatal(err)
	}
	if _, err := db.NodeByGitSHA("missing"); err != nil {
		t.Fatal(err)
	}
}

func TestRemoteSyncedObjectsBatchesOver500AndIsolatesRemoteRoot(t *testing.T) {
	db, err := OpenDB(filepath.Join(t.TempDir(), "index.sqlite"))
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()

	oids := make([]string, 0, 620)
	for i := 0; i < 600; i++ {
		oids = append(oids, fmt.Sprintf("sha256:%064d", i))
	}
	// Include duplicates to verify deduplication.
	oids = append(oids, oids[0], oids[10], "")

	rootA := "/apps/baiduyunStorage/nd/repos/proj-a"
	rootB := "/apps/baiduyunStorage/nd/repos/proj-b"
	if err := db.MarkRemoteObjectsSynced(rootA, oids[:550]); err != nil {
		t.Fatal(err)
	}
	unsyncedA, err := db.FilterUnsyncedObjects(rootA, oids)
	if err != nil {
		t.Fatal(err)
	}
	if len(unsyncedA) != 50 {
		t.Fatalf("unsyncedA = %d, want 50", len(unsyncedA))
	}
	// A different remoteRoot must not inherit rootA's synced records.
	unsyncedB, err := db.FilterUnsyncedObjects(rootB, oids)
	if err != nil {
		t.Fatal(err)
	}
	if len(unsyncedB) != 600 {
		t.Fatalf("unsyncedB = %d, want 600", len(unsyncedB))
	}
}

func TestDeletePendingUploadAndRecordObjectsBatch(t *testing.T) {
	db, err := OpenDB(filepath.Join(t.TempDir(), "index.sqlite"))
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()

	if err := db.EnqueuePending(PendingSync{CommitID: "c1", BlockID: "node-c1", Branch: "main"}, "queued", "ok", "/r"); err != nil {
		t.Fatal(err)
	}
	if err := db.UpdatePendingUpload("c1", "/r/obj1", UploadResume{UploadID: "u1"}); err != nil {
		t.Fatal(err)
	}
	if err := db.UpdatePendingUpload("c1", "/r/obj2", UploadResume{UploadID: "u2"}); err != nil {
		t.Fatal(err)
	}
	if err := db.DeletePendingUpload("c1", "/r/obj1"); err != nil {
		t.Fatal(err)
	}
	w, err := db.LoadSyncWait()
	if err != nil {
		t.Fatal(err)
	}
	if _, exists := w.Pending[0].Uploads["/r/obj1"]; exists {
		t.Fatalf("expected /r/obj1 deleted from uploads_json: %+v", w.Pending[0].Uploads)
	}
	if got := w.Pending[0].Uploads["/r/obj2"].UploadID; got != "u2" {
		t.Fatalf("expected /r/obj2 preserved, got %q", got)
	}

	refs := []ObjectRef{
		{ObjectID: "sha256:aaa", Size: 10, SHA256: "aaa"},
		{ObjectID: "sha256:bbb", Size: 20, SHA256: "bbb"},
		{ObjectID: "sha256:ccc", Size: 30, SHA256: "ccc"},
	}
	if err := db.RecordObjectsBatch(refs, "node-c1"); err != nil {
		t.Fatal(err)
	}
	got, err := db.ObjectsForBlock("node-c1")
	if err != nil {
		t.Fatal(err)
	}
	if len(got) != 3 {
		t.Fatalf("ObjectsForBlock = %d, want 3", len(got))
	}
}

func TestWriteContentObjectSkipsRewriteWhenAlreadyPresent(t *testing.T) {
	root := t.TempDir()
	layout := NewLayout(root)
	store, err := NewStore(filepath.Join(root, "index.sqlite"), layout, RemoteLayout{}, nil, DefaultConfig())
	if err != nil {
		t.Fatal(err)
	}
	defer store.Close()

	payload := []byte("immutable content payload")
	ref1, err := store.WriteContentObject(payload, "")
	if err != nil {
		t.Fatal(err)
	}
	objPath := store.Layout.ObjectPath(ref1.ObjectID)
	past := time.Now().Add(-time.Hour).Truncate(time.Second)
	if err := os.Chtimes(objPath, past, past); err != nil {
		t.Fatal(err)
	}

	ref2, err := store.WriteContentObject(payload, "")
	if err != nil {
		t.Fatal(err)
	}
	if ref2 != ref1 {
		t.Fatalf("ref mismatch: %+v vs %+v", ref1, ref2)
	}
	info, err := os.Stat(objPath)
	if err != nil {
		t.Fatal(err)
	}
	if !info.ModTime().Equal(past) {
		t.Fatalf("existing object was unnecessarily rewritten: mtime=%v want=%v", info.ModTime(), past)
	}
}
