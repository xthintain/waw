# Contract fixtures

Read-only capture of the wire contracts frozen for the Rust rewrite (T002).

| File                                        | Source                                                         | Rules                                                                                                                                                     |
| ------------------------------------------- | -------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `docx/fixtures/contracts/tool-catalog.json` | `tui/src/agent/composition.ts` (`mode: 'desktop'`)             | 121 definitions, `name`/`description`/`usage`/`inputSchema`/`source`/`scope`/`category`, sorted by code-unit name ascending. Absent optionals are `null`. |
| `docx/fixtures/contracts/health.json`       | `services/{auth-service,gateway}/src/api/health.controller.ts` | Exact `{status, requestId, service}` bodies. The normalization allow-list is exactly `["requestId"]`.                                                     |

The capture is read-only with respect to TypeScript sources: it imports the
existing composition, never edits it, and never regenerates
`tui/test/fixtures/tool-catalog.snapshot.json` (that file belongs to the TUI
snapshot test; A4 requires it to keep passing untouched).

```bash
bash scripts/contracts/capture.sh            # write fixtures
bash scripts/contracts/capture.sh --check    # stale check (exit 1 on drift)
```

It runs under `tui/node_modules/.bin/tsx` because the TUI package owns that
dependency. `TUI_CONFIG_DIR` and `WAW_WS_ROOT` are redirected to a fresh temp
directory for each run.

Rust-side assertions live in `rust/crates/waw-contracts/tests/fixtures.rs` and
`tests/health.rs` (`cargo test -p waw-contracts`).
