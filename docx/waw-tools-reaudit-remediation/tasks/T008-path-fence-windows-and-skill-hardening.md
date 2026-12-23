# T008: Windows `path_fence` Edge Cases, `fs::remove` Root Guard & `skill` Containment Hardening

- **Mode**: `EDIT`
- **Author Model**: `Gemini Hydrogen (High)`
- **Executor Model**: `Gemini Helium (High)`
- **TypeName**: `self`
- **Workspace**: `inherit`
- **Depends On**: `T003`

## Goal

Fix `REAUDIT-24` (`skill.rs` + `skill-book/read.ts`), `REAUDIT-25` (`path_fence.rs` + `fs.rs`), and `REAUDIT-32` (parity/unit tests) so extended Windows device names and `\\?\` verbatim prefixes are handled accurately, `fs::remove` guards canonicalized root equality, and `skill::read` enforces `skills_dir` containment and Win32 segment safety.

## Context

- Workspace: `D:\workspace\waw`
- Plan reference: `D:\workspace\waw\docx\waw-tools-reaudit-remediation\plan\PLAN.md`
- Relevant files:
  - `D:\workspace\waw\native\waw-tools\src\tools\path_fence.rs` (lines 1-154)
  - `D:\workspace\waw\native\waw-tools\src\tools\fs.rs` (lines 1-85, 380-430)
  - `D:\workspace\waw\native\waw-tools\src\tools\skill.rs` (lines 1-407)
  - `D:\workspace\waw\tui\src\plugin-hub\skill-book\read.ts` (lines 1-226)
  - `D:\workspace\waw\tui\test\native-skill-parity.test.ts`
  - `D:\workspace\waw\tui\test\native-tools-parity.test.ts`

## Owned Paths (Strict Scope)

- Allowed to modify:
  - `D:\workspace\waw\native\waw-tools\src\tools\path_fence.rs`
  - `D:\workspace\waw\native\waw-tools\src\tools\fs.rs`
  - `D:\workspace\waw\native\waw-tools\src\tools\skill.rs`
  - `D:\workspace\waw\tui\src\plugin-hub\skill-book\read.ts`
  - `D:\workspace\waw\tui\test\native-skill-parity.test.ts`
  - `D:\workspace\waw\tui\test\native-tools-parity.test.ts`
- Forbidden / Non-goals:
  - Do not modify `resolve-path.ts` unless strictly needed (not owned; check first—`path_fence.rs` and `skill-book/read.ts` own the fixes).
  - Do not run `git commit` / `git push` or alter remotes.

## Implementation Steps

1. **Harden `path_fence.rs` & `fs.rs` (`REAUDIT-25`)**:
   - In `path_fence.rs:is_reserved_windows_device_name`:
     - Add `"CONIN$" | "CONOUT$" | "CLOCK$"` alongside `"CON" | "PRN" | "AUX" | "NUL"`.
     - Expand `COM` / `LPT` suffix check to `"0" | "1" | "2" | "3" | "4" | "5" | "6" | "7" | "8" | "9" | "\u{00B9}" | "\u{00B2}" | "\u{00B3}"` (`COM0`..`COM9`, `LPT0`..`LPT9`, plus superscripts `¹`, `²`, `³`).
   - In `path_fence.rs:within_root`:
     - On `#[cfg(windows)]`, normalize/strip any Windows verbatim prefix (`\\?\` and `\\?\UNC\`) before comparing components case-insensitively, so comparing a verbatim canonical path (`\\?\C:\ws`) against a non-verbatim path (`C:\ws\file`) or vice versa does not falsely fail closed while genuine escapes are still rejected!
   - In `fs.rs::remove`:
     - Compare `paths_equal` on BOTH `(root, resolved)` AND `(canonicalize_best_effort(&root), canonicalize_best_effort(&resolved))` before removing, so Windows 8.3 short-name aliases (`MYPROJ~1`) can never bypass `"cannot remove workspace root"`.
2. **Harden `skill.rs` & `skill-book/read.ts` (`REAUDIT-24`)**:
   - In `skill.rs`:
     - In both `read_main_book` and `read`: canonicalize `skills_dir` (`let skills_root = fs::canonicalize(skills_dir)`) AND `book` (`fs::canonicalize(skills_root.join(&id))`), and verify `super::path_fence::within_root(&skills_root, &book) && !paths_equal_canonical(&skills_root, &book)` (rejecting symlinked books pointing outside `skills_dir`).
     - In `read_book_file_owned`: replace `if target == book || !target.starts_with(book)` with `if !super::path_fence::within_root(book, &target) || target == book` (case-insensitive on Windows and verbatim-safe!).
     - In `split_relative_path`: call `super::path_fence::validate_target_segments(file)` (rejecting trailing dots/spaces, colons/ADS, control chars, and reserved Windows device names like `CON`, `NUL.txt`, `COM0`, `CONIN$`).
   - In `tui/src/plugin-hub/skill-book/read.ts`:
     - Add helper `isInsideDir(parent: string, child: string): boolean` using case-insensitive `relative(parent, child)` on `process.platform === 'win32'` (matching `resolve-path.ts`!).
     - In `readSkillText` and `readSkillFile`: canonicalize `skillsDir` via `realpathSync(req.skillsDir)`, canonicalize `bookDir = realpathSync(join(skillsRoot, id))`, and verify `bookDir !== skillsRoot && isInsideDir(skillsRoot, bookDir)` (throwing `拒绝读取 skill 目录之外的路径：${id}` if escaped!).
     - In `readBookFile`: replace case-sensitive `target.startsWith(\`${bookDir}${sep}\`)`with`!isInsideDir(bookDir, target) || target === bookDir` (case-insensitive on Windows!).
     - In `splitRelativePath`: validate segments against Win32 alias traps (control chars, `:`, trailing `.` or `' '`, and reserved Windows device names including `CONIN$`, `CONOUT$`, `CLOCK$`, `COM0..9`, `LPT0..9`, superscripts).
3. **Tests (`REAUDIT-32`)**:
   - In `path_fence.rs` & `fs.rs`: test `CONIN$`, `CONOUT$`, `CLOCK$`, `COM0`, `LPT0`, `COM¹`, `LPT²`, and `within_root` across `\\?\` vs non-`\\?\` Windows-style paths.
   - In `skill.rs` & `native-skill-parity.test.ts`: test symlinked skill book escaping `skillsDir` is refused by both TS and Rust; test Win32 reserved segment (`CON.md`, `foo.`) rejection in `file`.
   - In `native-tools-parity.test.ts`: verify extended Windows device name rejection in `fs::*`.

## Verification Gate

- `cargo test --manifest-path D:\workspace\waw\native\waw-tools\Cargo.toml` -> expected: exit `0`.
- `cargo build --release --manifest-path D:\workspace\waw\native\waw-tools\Cargo.toml; $env:WAW_TOOLS_BIN='D:\workspace\waw\native\waw-tools\target\release\waw-tools.exe'; pnpm.cmd --filter @waw/tui test -- test/native-skill-parity.test.ts test/native-tools-parity.test.ts; Remove-Item Env:WAW_TOOLS_BIN -ErrorAction SilentlyContinue` -> expected: exit `0`.

## Blocker Policy

If blocked by missing dependencies or failures outside owned paths, stop and return `STATUS: BLOCKED` with exact error output.

## Required Return Format

- `STATUS`: `DONE` | `FAILED` | `BLOCKED`
- `CHANGED_FILES`: list of absolute paths (or `none`)
- `SUMMARY`: 1–3 bullets with `file:line` references
- `VERIFICATION`: command(s), exit code, pass/fail summary
- `RISKS_OR_NOTES`: out-of-scope observations (untouched)
