package timeline

import (
	"os"
	"testing"
)

func TestAppRepoRootUsesOfficialAppsSandbox(t *testing.T) {
	if AppRoot != "/apps/baiduyunStorage" {
		t.Fatalf("AppRoot=%s", AppRoot)
	}
	if UserVisibleRoot != "/我的应用数据/baiduyunStorage" {
		t.Fatalf("UserVisibleRoot=%s", UserVisibleRoot)
	}
	if got := AppRepoRoot("demo"); got != "/apps/baiduyunStorage/nd/repos/demo" {
		t.Fatalf("repo=%s", got)
	}
	if got := AppRepoRoot(""); got != "/apps/baiduyunStorage/nd/repos/default" {
		t.Fatalf("empty=%s", got)
	}
}

func TestRemoteObjectPathAvoidsColon(t *testing.T) {
	r := NewRemoteLayout(AppRepoRoot("demo"))
	got := r.ObjectPath("sha256:abcd")
	want := "/apps/baiduyunStorage/nd/repos/demo/objects/sha256/ab/abcd"
	if got != want {
		t.Fatalf("got %s want %s", got, want)
	}
}

func TestSyncWaitEnqueueAndClear(t *testing.T) {
	l := NewLayout(t.TempDir())
	item := PendingSync{CommitID: "c1", BlockID: "node-c1", Branch: "main"}
	if err := EnqueuePending(l, item, WaitExpired, "token expired", AppRepoRoot("p")); err != nil {
		t.Fatal(err)
	}
	w, err := LoadSyncWait(l)
	if err != nil {
		t.Fatal(err)
	}
	if w.Reason != WaitExpired || len(w.Pending) != 1 || w.Pending[0].CommitID != "c1" {
		t.Fatalf("%+v", w)
	}
	if err := EnqueuePending(l, PendingSync{CommitID: "c2", BlockID: "node-c2", Branch: "main"}, WaitExpired, "token expired", AppRepoRoot("p")); err != nil {
		t.Fatal(err)
	}
	if err := RemovePending(l, "c1"); err != nil {
		t.Fatal(err)
	}
	w, _ = LoadSyncWait(l)
	if len(w.Pending) != 1 || w.Pending[0].CommitID != "c2" {
		t.Fatalf("%+v", w)
	}
	if err := RemovePending(l, "c2"); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(l.SyncWaitPath()); !os.IsNotExist(err) {
		t.Fatalf("wait file should be removed when empty: %v", err)
	}
}
