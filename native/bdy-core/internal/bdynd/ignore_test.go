package bdynd

import "testing"

func TestBuiltinIgnoreSkipsNestedHeavyDirs(t *testing.T) {
	m := IgnoreMatcher{}
	cases := []struct {
		rel  string
		dir  bool
		want bool
	}{
		{"web/node_modules", true, true},
		{"web/node_modules/foo/index.js", false, true},
		{"unit/.venv/lib64", true, true},
		{"services/agent-service/dist", true, true},
		{"web/src/pages/ChatPage.tsx", false, false},
		{".git", true, true},
		{DirName + "/timeline", true, true},
		{".waw/logs/agent.log", false, true},
	}
	for _, c := range cases {
		if got := m.Ignored(c.rel, c.dir); got != c.want {
			t.Fatalf("Ignored(%q, %v)=%v want %v", c.rel, c.dir, got, c.want)
		}
	}
}
