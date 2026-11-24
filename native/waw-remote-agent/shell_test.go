package main

import (
	"context"
	"errors"
	"strings"
	"testing"
)

func lookPathOf(found ...string) func(string) (string, error) {
	set := make(map[string]bool, len(found))
	for _, name := range found {
		set[name] = true
	}
	return func(name string) (string, error) {
		if set[name] {
			return "/bin/" + name, nil
		}
		return "", errors.New("not found")
	}
}

func TestPickShellPOSIXPrefersBash(t *testing.T) {
	spec, err := pickShell("linux", lookPathOf("bash", "sh"))
	if err != nil {
		t.Fatal(err)
	}
	if spec.exe != "bash" || spec.flavor != "posix" || spec.name != "bash" {
		t.Fatalf("unexpected spec: %+v", spec)
	}
	if len(spec.prefix) != 1 || spec.prefix[0] != "-lc" {
		t.Fatalf("unexpected prefix: %v", spec.prefix)
	}
}

func TestPickShellPOSIXFallsBackToSh(t *testing.T) {
	spec, err := pickShell("linux", lookPathOf("sh"))
	if err != nil {
		t.Fatal(err)
	}
	if spec.exe != "sh" || spec.flavor != "posix" {
		t.Fatalf("unexpected spec: %+v", spec)
	}
}

func TestPickShellWindowsPrefersPwsh(t *testing.T) {
	spec, err := pickShell("windows", lookPathOf("pwsh", "powershell"))
	if err != nil {
		t.Fatal(err)
	}
	if spec.exe != "/bin/pwsh" || spec.flavor != "powershell" || spec.name != "pwsh" {
		t.Fatalf("unexpected spec: %+v", spec)
	}
	want := []string{"-NoProfile", "-NoLogo", "-NonInteractive", "-Command"}
	if strings.Join(spec.prefix, " ") != strings.Join(want, " ") {
		t.Fatalf("unexpected prefix: %v", spec.prefix)
	}
}

func TestPickShellWindowsFallsBackToWindowsPowerShell(t *testing.T) {
	spec, err := pickShell("windows", lookPathOf("powershell"))
	if err != nil {
		t.Fatal(err)
	}
	if spec.name != "powershell" || spec.flavor != "powershell" {
		t.Fatalf("unexpected spec: %+v", spec)
	}
}

func TestPickShellWindowsRefusesWithoutPowerShell(t *testing.T) {
	if _, err := pickShell("windows", lookPathOf()); err == nil {
		t.Fatal("expected an error when neither pwsh nor powershell exists")
	}
}

func TestWrapPowerShellReportsFailures(t *testing.T) {
	script := wrapPowerShell("Get-ChildItem C:/missing")
	if !strings.Contains(script, "[Console]::OutputEncoding=[Text.Encoding]::UTF8") {
		t.Fatal("output encoding is not forced")
	}
	if !strings.Contains(script, "$ProgressPreference = 'SilentlyContinue'") {
		t.Fatal("progress records would be serialised as CLIXML on stderr")
	}
	if !strings.Contains(script, "$ErrorActionPreference = 'Stop'") {
		t.Fatal("cmdlet failures would not terminate")
	}
	if !strings.Contains(script, "$global:LASTEXITCODE = 0") {
		t.Fatal("LASTEXITCODE is not initialised")
	}
	if !strings.Contains(script, "if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }") {
		t.Fatal("native exit code is not propagated")
	}
	if !strings.Contains(script, "[Console]::Error.WriteLine($_.Exception.Message)") {
		t.Fatal("the catch must write plain text, not a CLIXML error record")
	}
	if !strings.Contains(script, "Get-ChildItem C:/missing") {
		t.Fatal("the original command is missing")
	}
}

func TestCommandKeepsPOSIXCommandsVerbatim(t *testing.T) {
	spec, err := pickShell("linux", lookPathOf("bash"))
	if err != nil {
		t.Fatal(err)
	}
	cmd := spec.command(context.Background(), "echo hi")
	if got := strings.Join(cmd.Args, "\x00"); got != "bash\x00-lc\x00echo hi" {
		t.Fatalf("unexpected argv: %q", cmd.Args)
	}
}

func TestCommandWrapsPowerShellCommands(t *testing.T) {
	spec, err := pickShell("windows", lookPathOf("pwsh"))
	if err != nil {
		t.Fatal(err)
	}
	cmd := spec.command(context.Background(), "Get-Location")
	want := wrapPowerShell("Get-Location")
	if cmd.Args[len(cmd.Args)-1] != want {
		t.Fatalf("last arg is not the wrapped script: %q", cmd.Args[len(cmd.Args)-1])
	}
	if !strings.Contains(want, "Get-Location") {
		t.Fatal("the original command is missing from the wrapper")
	}
}
