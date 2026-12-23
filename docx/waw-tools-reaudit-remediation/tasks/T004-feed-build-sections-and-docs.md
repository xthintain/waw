# T004: `emitScoped` Empty-String Fix, `build.ps1` Fail-Fast, `spec_sections` UTF-16/Heading Parity & Doc Counts

- **Mode**: `EDIT`
- **Author Model**: `Gemini Hydrogen (High)`
- **Executor Model**: `Gemini Helium (High)`
- **TypeName**: `self`
- **Workspace**: `inherit`
- **Depends On**: `-`

## Goal

Fix `REAUDIT-16` (`feed.ts`), `REAUDIT-17` (`build.ps1`), `REAUDIT-18` (`spec_sections.rs`), and `REAUDIT-33` (update stale `39` tool count to `62` in `CLAUDE.md`, `docs/tui.md`, and `waw-tools.ts`).

## Context

- Workspace: `D:\workspace\waw`
- Plan reference: `D:\workspace\waw\docx\waw-tools-reaudit-remediation\plan\PLAN.md`
- Relevant files:
  - `D:\workspace\waw\tui\src\feed\feed.ts` (lines 178-197: `emit` and `emitScoped`)
  - `D:\workspace\waw\tui\test\feed.test.ts`
  - `D:\workspace\waw\native\waw-tools\build.ps1` (lines 1-17)
  - `D:\workspace\waw\native\waw-tools\src\tools\spec_sections.rs` (lines 26-114)
  - `D:\workspace\waw\CLAUDE.md` (line 52)
  - `D:\workspace\waw\docs\tui.md` (lines 820-822)
  - `D:\workspace\waw\tui\src\host\native-tools\waw-tools.ts` (lines 247-251: `supports` comment ONLY)

## Owned Paths (Strict Scope)

- Allowed to modify:
  - `D:\workspace\waw\tui\src\feed\feed.ts`
  - `D:\workspace\waw\tui\test\feed.test.ts`
  - `D:\workspace\waw\native\waw-tools\build.ps1`
  - `D:\workspace\waw\native\waw-tools\src\tools\spec_sections.rs`
  - `D:\workspace\waw\CLAUDE.md`
  - `D:\workspace\waw\docs\tui.md`
  - `D:\workspace\waw\tui\src\host\native-tools\waw-tools.ts` (comment at lines 247-251 only)
- Forbidden / Non-goals:
  - Do not modify any code logic in `waw-tools.ts` (reserved for `T010` in Wave 4).
  - Do not run `git commit` / `git push` or alter remotes.

## Implementation Steps

1. **Fix `emitScoped` & `emit` empty `sessionId === ''` (`REAUDIT-16`)**:
   - In `tui/src/feed/feed.ts:178-197`:
     - In `emitScoped(event, sessionId)`:
       `const caller = typeof sessionId === 'string' && sessionId ? sessionId : undefined`
       `const explicit = typeof event.sessionId === 'string' && event.sessionId ? event.sessionId : undefined`
       `const sid = caller ?? explicit ?? activeId`
     - In `emit(e, forSession, forRequest)`:
       Treat `forSession === ''` as `undefined` (`const targetSession = forSession === '' ? undefined : forSession`) while preserving `forSession === null` (explicitly no session).
   - Add a regression test in `tui/test/feed.test.ts` proving that calling `kernel.bundled.emit(event, '')` (or `onEvent` with `sessionId === ''`) preserves `event.sessionId` (or falls back to `activeId`) and attaches `requestId`.
2. **Fail fast on `cargo build` failure in `build.ps1` (`REAUDIT-17`)**:
   - In `native/waw-tools/build.ps1`, immediately after `cargo build --release --manifest-path (Join-Path $root 'Cargo.toml')`, add:
     `if ($LASTEXITCODE -ne 0) { throw "cargo build --release failed with exit code $LASTEXITCODE" }`
3. **Fix `spec_sections.rs` UTF-16 slice & `#`-only headings (`REAUDIT-18`)**:
   - In `js_slice_range(text: &str, offset: usize, cap: usize) -> String`:
     Change condition `if next > offset && pos < end` to `if pos >= offset && pos < end` so supplementary-plane characters (`len_utf16() == 2`) are emitted on at most one page (where their start index `pos` falls inside `[offset, offset + cap)`), never duplicated across consecutive pages.
   - In `parse_h2(line: &str)` and `first_heading(text: &str)`:
     Match JS `/^##(?!#)\s+(.+?)\s*#*\s*$/` and `/^#\s+(.+?)\s*#*\s*$/m`:
     After trimming trailing whitespace (`let content = trimmed_start.trim_end();`), if `content.is_empty()` skip/return `None`; let `without_hash = content.trim_end_matches('#').trim_end();`; if `without_hash.is_empty()` return `Some(&content[..1])` (i.e. `"#"`), matching JS non-greedy `(.+?)` before `\s*#*$`!
   - Add unit tests in `spec_sections.rs` covering `"😀a"` paginated by `cap = 1`, `"## #"`, `"## ###"`, and `"# #"`.
4. **Update stale `39` tool count to `62` (`REAUDIT-33`)**:
   - Update `CLAUDE.md` line 52 (`39` -> `62`, matching `AGENTS.md` which lists the 62 tools including `spec::*` 17 and `cmd::plan::*` 7).
   - Update `docs/tui.md` line 822 (`39` -> `62`).
   - Update `tui/src/host/native-tools/waw-tools.ts` line 248 comment (`39` -> `62`).

## Verification Gate

- `cargo test --manifest-path D:\workspace\waw\native\waw-tools\Cargo.toml spec_sections` -> expected: exit `0`.
- `pnpm.cmd --filter @waw/tui test -- test/feed.test.ts` -> expected: exit `0`.

## Blocker Policy

If blocked by missing dependencies or failures outside owned paths, stop and return `STATUS: BLOCKED` with exact error output.

## Required Return Format

- `STATUS`: `DONE` | `FAILED` | `BLOCKED`
- `CHANGED_FILES`: list of absolute paths (or `none`)
- `SUMMARY`: 1–3 bullets with `file:line` references
- `VERIFICATION`: command(s), exit code, pass/fail summary
- `RISKS_OR_NOTES`: out-of-scope observations (untouched)
