# T003: Use `$PID`-Unique Temp Filename in `native/waw-tools/build.ps1`

- **Mode**: `EDIT`
- **Author Model**: `Gemini Hydrogen (High)`
- **Executor Model**: `Gemini Helium (High)`
- **TypeName**: `self`
- **Workspace**: `inherit`
- **Depends On**: `-`

## Goal

Update `native/waw-tools/build.ps1` to use a `$PID`-unique temporary binary path with guaranteed `finally` cleanup (`WAW-AUDIT-12`).

## Context

- Workspace: `D:\workspace\waw`
- Plan reference: `D:\workspace\waw\docx\waw-tools-gap-remediation\plan\PLAN.md`
- Relevant files:
  - `D:\workspace\waw\native\waw-tools\build.ps1` (lines 1–16: fixed `.waw-tools.tmp.exe` copy & move)
  - `D:\workspace\waw\native\waw-tools\build.sh` (lines 13–17: reference `$$`-unique temp naming on POSIX)

## Owned Paths (Strict Scope)

- Allowed to modify:
  - `D:\workspace\waw\native\waw-tools\build.ps1`
- Forbidden / Non-goals:
  - **Do NOT invoke `cargo build` or execute `build.ps1` in Wave 1** (`T004` is editing `native/waw-tools/src/tools/` in parallel; `T008` executes `build.ps1` in Wave 4 after all Rust edits finish).
  - Do not modify `build.sh` or any `.rs` file.
  - Do not run `git commit`, `git push`, or alter remotes.

## Implementation / Research Steps

1. Update `D:\workspace\waw\native\waw-tools\build.ps1` line 6 from `$tmp = Join-Path $dist '.waw-tools.tmp.exe'` to `$tmp = Join-Path $dist ".waw-tools.$PID.tmp.exe"`.
2. Wrap `Copy-Item` and `Move-Item` in `try { ... } catch { throw "could not replace waw-tools.exe; close WAW and retry: $($_.Exception.Message)" } finally { Remove-Item $tmp -Force -ErrorAction SilentlyContinue }` so `$tmp` is always cleaned up on failure or interruption.
3. Validate PowerShell syntax cleanly via AST parser (without running `cargo build`).

## Verification Gate

- `powershell -NoProfile -Command "$errors = $null; [void][System.Management.Automation.Language.Parser]::ParseFile('D:\workspace\waw\native\waw-tools\build.ps1', [ref]$null, [ref]$errors); if ($errors.Count -gt 0) { $errors | ForEach-Object { Write-Error $_ }; exit 1 }"` -> expected: exit `0`, 0 parse errors.

## Blocker Policy

If blocked by missing dependencies, permissions, ambiguity, or failures outside owned paths, stop and return `STATUS: BLOCKED` with exact error output.

## Required Return Format

- `STATUS`: `DONE` | `FAILED` | `BLOCKED`
- `CHANGED_FILES`: list of absolute paths (or `none`)
- `SUMMARY`: 1–3 bullets with `file:line` references
- `VERIFICATION`: command(s), exit code, pass/fail summary
- `RISKS_OR_NOTES`: out-of-scope observations (untouched)
