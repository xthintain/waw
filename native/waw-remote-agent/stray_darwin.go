//go:build darwin

package main

import (
	"os"
	"os/exec"
	"syscall"
	"time"
)

// killStrayRemoteAgents does what the Linux version reads from /proc: macOS has
// no procfs, so it asks `ps` for pid/ppid/command and only stops leftover
// worker children of THIS daemon (ppid == os.Getpid()).
func killStrayRemoteAgents(self string, parentPID int) {
	if parentPID <= 0 {
		return
	}
	out, err := exec.Command("/bin/ps", "-axo", "pid=,ppid=,command=").Output()
	if err != nil {
		return
	}
	for _, pid := range findStrayPIDsFromPS(string(out), self, os.Getpid(), parentPID) {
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
