package main

import "testing"

// newTestCore builds a core whose cached SQLite stores are closed before the
// test's temporary directories are removed. Windows refuses to unlink a file
// that still has an open handle.
func newTestCore(t *testing.T) *core {
	t.Helper()
	c := newCore()
	t.Cleanup(c.close)
	return c
}
