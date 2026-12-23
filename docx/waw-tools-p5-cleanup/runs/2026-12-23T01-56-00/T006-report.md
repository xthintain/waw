# T006 Report — Convert Desktop Parity Tests & Verify `native-wiring.test.ts`

- **Executor**: `Gemini Helium (High)` (`85572af5-b1c2-4aeb-bf48-d6f99484eda1`)
- **Status**: `DONE`
- **Changed Files**:
  - `D:\workspace\waw\tui\test\native-tools-parity.test.ts`
  - `D:\workspace\waw\tui\test\native-skill-parity.test.ts`
  - `D:\workspace\waw\tui\test\native-code-parity.test.ts`
  - `D:\workspace\waw\tui\test\native-syntax-parity.test.ts`
  - `D:\workspace\waw\tui\test\native-web-parity.test.ts`
  - `D:\workspace\waw\tui\test\native-patch-parity.test.ts`
  - `D:\workspace\waw\tui\test\native-sandbox-parity.test.ts`
  - `D:\workspace\waw\tui\test\native-wiring.test.ts`

## Summary

- Converted 7 desktop parity suites to direct Rust `waw-tools` contract/regression tests preserving all edge-case, symlink, Win32 reserved-name, encoding/CRLF/UTF-16/GB18030, cancellation, `edits` ledger, and Lua `NATIVE_SYNTAX_FALLBACK` assertions, plus migrated all 26 SSRF host & `WAW_ALLOW_PRIVATE_FETCH` tests from deleted `web-url.test.ts` into `native-web-parity.test.ts`.
- Cleaned dead `WAW_TOOL_RUNTIME` setup from `native-wiring.test.ts` (`native-bdy-parity.test.ts` already tested `WawTools` directly).

## Verification

- `vitest run` (all 9 desktop native/wiring suites) -> exit `0` (`9 passed (9)`, `88 passed | 5 skipped`).
