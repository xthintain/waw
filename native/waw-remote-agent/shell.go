package main

import (
	"context"
	"errors"
	"os/exec"
	"runtime"
)

/**
 * How one command string becomes a process on THIS host.
 *
 * The worker used to hardcode `bash -lc` / `sh -lc`. That is right on Linux and
 * macOS and wrong on Windows, where a Windows remote has no POSIX shell at all:
 * PowerShell is the only interpreter both Windows installs are guaranteed to
 * have. cmd.exe is deliberately NOT a fallback — its quoting and semantics
 * differ from PowerShell in exactly the ways a model's command would trip on;
 * the bootstrap side (the desktop bridge) uses cmd only for its own fixed
 * scripts.
 */
type shellSpec struct {
	exe    string
	prefix []string
	flavor string // "posix" | "powershell"
	name   string // bash / sh / pwsh / powershell, for ping
}

func pickShell(goos string, lookPath func(string) (string, error)) (shellSpec, error) {
	if goos == "windows" {
		for _, name := range []string{"pwsh", "powershell"} {
			if exe, err := lookPath(name); err == nil {
				return shellSpec{
					exe:    exe,
					prefix: []string{"-NoProfile", "-NoLogo", "-NonInteractive", "-Command"},
					flavor: "powershell",
					name:   name,
				}, nil
			}
		}
		return shellSpec{}, errors.New("windows remote needs PowerShell (pwsh or powershell) on PATH")
	}
	if _, err := lookPath("bash"); err == nil {
		return shellSpec{exe: "bash", prefix: []string{"-lc"}, flavor: "posix", name: "bash"}, nil
	}
	return shellSpec{exe: "sh", prefix: []string{"-lc"}, flavor: "posix", name: "sh"}, nil
}

func defaultShell() (shellSpec, error) {
	return pickShell(runtime.GOOS, exec.LookPath)
}

func (s shellSpec) command(ctx context.Context, cmdLine string) *exec.Cmd {
	script := cmdLine
	if s.flavor == "powershell" {
		script = wrapPowerShell(cmdLine)
	}
	args := make([]string, 0, len(s.prefix)+1)
	args = append(args, s.prefix...)
	args = append(args, script)
	return exec.CommandContext(ctx, s.exe, args...)
}

/**
 * `-Command` runs a script, not a single command: without this tail a failing
 * native command (or a failed cmdlet) still ends with PowerShell's own exit
 * code 0, and the host would report success for a command that failed.
 *
 * `$LASTEXITCODE` is only set by native commands, so it is initialised and only
 * consulted when non-zero; cmdlet failures are terminating (`Stop`) and go
 * through the catch. The catch writes plain text because Windows PowerShell
 * serialises its own error stream as CLIXML when stderr is a pipe, which turns
 * a one-line failure into `#< CLIXML … _x000D_` wire noise. UTF-8 both ways
 * keeps Chinese output and byte counts from being mangled by the code page.
 */
func wrapPowerShell(script string) string {
	return "[Console]::OutputEncoding=[Text.Encoding]::UTF8\n" +
		"$ProgressPreference = 'SilentlyContinue'\n" +
		"$ErrorActionPreference = 'Stop'\n" +
		"try {\n" +
		"$global:LASTEXITCODE = 0\n" +
		script + "\n" +
		"if (-not $?) { exit 1 }\n" +
		"if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }\n" +
		"exit 0\n" +
		"} catch {\n" +
		"[Console]::Error.WriteLine($_.Exception.Message)\n" +
		"exit 1\n" +
		"}\n"
}
