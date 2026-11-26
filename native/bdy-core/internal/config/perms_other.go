//go:build !windows

package config

// restrictToCurrentUser is a no-op on POSIX hosts, where the 0600 mode set by
// savePath already limits the file to its owner.
func restrictToCurrentUser(string) {}
