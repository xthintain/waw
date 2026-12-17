//go:build linux

package main

import (
	"os"
	"strconv"
	"strings"
	"syscall"
	"time"
)

// killStrayRemoteAgents scans /proc and stops leftover worker children of THIS
// daemon (ppid == parentPID) running the same binary. Other sessions, unrelated
// standalone workers and other daemons' workers are left untouched.
func killStrayRemoteAgents(self string, parentPID int) {
	if parentPID <= 0 {
		return
	}
	entries, err := os.ReadDir("/proc")
	if err != nil {
		return
	}
	// `self` is the path the daemon was started as and may itself be a link
	// (nix store, /usr/local/bin, a symlinked workspace); /proc/<pid>/exe is the
	// resolved image. Compare both forms so neither spelling misses the other.
	realSelf := realPath(self)
	for _, entry := range entries {
		pid, err := strconv.Atoi(entry.Name())
		if err != nil || pid == os.Getpid() {
			continue
		}
		exe, err := os.Readlink("/proc/" + entry.Name() + "/exe")
		if err != nil || (exe != self && realPath(exe) != realSelf) {
			continue
		}
		if processParentPID(pid) != parentPID {
			continue
		}
		raw, err := os.ReadFile("/proc/" + entry.Name() + "/cmdline")
		if err != nil {
			continue
		}
		isDaemon := false
		for _, arg := range strings.Split(string(raw), "\x00") {
			if arg == "--daemon" {
				isDaemon = true
				break
			}
		}
		// 守护进程常驻负责唤醒；只回收本 daemon 的子 worker。
		if isDaemon {
			continue
		}
		p, err := os.FindProcess(pid)
		if err != nil {
			continue
		}
		_ = p.Signal(syscall.SIGTERM)
		go func(p *os.Process) {
			time.Sleep(2 * time.Second)
			_ = p.Kill()
		}(p)
	}
}

// processParentPID reads the PPID from /proc/<pid>/stat. The comm field can
// contain spaces and parentheses, so parse after the last ')'.
func processParentPID(pid int) int {
	raw, err := os.ReadFile("/proc/" + strconv.Itoa(pid) + "/stat")
	if err != nil {
		return 0
	}
	text := string(raw)
	end := strings.LastIndexByte(text, ')')
	if end < 0 || end+1 >= len(text) {
		return 0
	}
	fields := strings.Fields(text[end+1:])
	if len(fields) < 2 {
		return 0
	}
	ppid, err := strconv.Atoi(fields[1])
	if err != nil {
		return 0
	}
	return ppid
}
