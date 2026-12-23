# T007 Report — Convert Plugin Parity Tests to Direct Rust Contract Tests

- **Executor**: `Gemini Helium (High)` (`4d11b995-4cdb-4601-b843-9a6e60ebe600`)
- **Status**: `DONE`
- **Changed Files**:
  - `D:\workspace\waw\tui\test\native-github-inspect-parity.test.ts`
  - `D:\workspace\waw\tui\test\native-github-search-parity.test.ts`
  - `D:\workspace\waw\tui\test\native-memory-parity.test.ts`
  - `D:\workspace\waw\tui\test\native-goal-parity.test.ts`
  - `D:\workspace\waw\tui\test\native-plan-parity.test.ts`
  - `D:\workspace\waw\tui\test\native-spec-parity.test.ts`

## Summary

- Converted all 6 plugin parity suites to direct `WawTools` Rust contract/golden/disk-byte/concurrency tests, preserving CRUD, legacy `memory.json` import, corrupt JSONL/JSON quarantine, cross-process locks, symlink escapes, `.edited/SKILL.md`, `emitNativePlan`, and `SPEC_BOOK_BY_TOOL` coverage.
- Strengthened direct contract assertions (`Authorization: Bearer file-token`, compact `memory.jsonl` format, `deep` + `featureSteps` row order, and UTF-16 `🚀` offset slicing).

## Verification

- `vitest run` (all 6 plugin suites) -> exit `0` (`6 passed (6)`, `33 passed (33)`).
