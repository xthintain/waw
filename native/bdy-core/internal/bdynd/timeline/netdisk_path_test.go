package timeline

import (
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
