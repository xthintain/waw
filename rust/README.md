# WAW Rust backend workspace

Strangler rewrite of the WAW backend execution surface. Specification and
rollout plan live in `docx/SPEC.md` and `docx/PLAN.md`; the Batch 1 task
matrix is `docx/TASKS.md`. Batch 1 is scaffolding only: no Node behavior,
protocol, or schema changes, and no runtime traffic is routed here yet.

## Crates

| Crate               | Role                                                       | Batch 1 task |
| ------------------- | ---------------------------------------------------------- | ------------ |
| `waw-contracts`     | serde wire DTOs, JSON Schema, error codes, event enums     | T002         |
| `waw-db`            | sqlx pool + repositories (no DDL; Prisma-compatible rows)  | T003         |
| `waw-auth`          | auth-service binary (internal `/auth/*`)                   | T004         |
| `waw-gateway`       | gateway binary (SPA, `/api`, transparent `/agent` WS)      | T005         |
| `waw-llm`           | provider abstraction + streaming wire adapters             | T006         |
| `waw-tools-host`    | `native/waw-tools` sidecar + 4-byte frame protocol         | T007         |
| `waw-agent`         | shared agent core (run loop, session, context, plans)      | T008         |
| `waw-host`          | TUI/Desktop host (HTTP, SSE, newline-delimited JSON stdio) | T009         |
| `waw-workflow`      | workflow graph, nodes, runner, worker                      | T010         |
| `waw-plugins`       | plugin hub, MCP client, Node runner lifecycle              | T011         |
| `waw-conformance`   | black-box conformance harness                              | T012         |
| `waw-runtime`       | composition adapters (agent core ↔ DB/LLM/tools)           | Phase 2      |
| `waw-agent-service` | agent-service HTTP binary (health/tools/agents/sessions)   | Phase 3      |

Every Batch 1 crate now has an implementation (contracts, repositories, auth,
gateway, LLM adapters, tools host, agent core, host, workflow, plugins, and the
conformance harness). The 11 stubs existed up front because an empty
`crates/*` glob would break `cargo metadata` (RT-01); their implementations
landed in the subsequent waves. `waw-runtime` was added in Phase 2 as the
composition-root adapter crate.

`waw-agent-service` is the Phase 3 HTTP composition root. Its default tool
surface is `docx/fixtures/contracts/agent-service-tools.json` (79 rows, exact
Node registration order and fields); the 121-row TUI catalogue remains at
`docx/fixtures/contracts/tool-catalog.json` for the shared agent core and tool
host. The two counts differ because Node's agent-service registers 79 tools
while the TUI exposes the wider 121-tool catalogue.

## Toolchain

- Edition 2021, workspace resolver 2.
- Stable Rust; `rust-toolchain.toml` requests `stable` plus `rustfmt` and
  `clippy` for rustup users.
- Non-rustup installs (for example Fedora packages) must provide `cargo`,
  `rustc`, `rustfmt`, and `clippy` separately.
- `Cargo.lock` is generated with the workspace and must stay with it; `target/`
  is ignored.

## Commands

```bash
cd rust
cargo metadata --no-deps        # workspace sanity check
cargo fmt --all --check
cargo clippy --workspace --all-targets -- -D warnings
cargo test --workspace
```

The audit-wave gate from the repository root runs all three checks:

```bash
scripts/check-rust.sh
```

The script defaults `CARGO_BUILD_JOBS=1`. Keep it at 1 on this host (about
5 GiB available) because parallel rustc jobs OOM. Task waves run
package-scoped checks with `CARGO_BUILD_JOBS=1`; workspace-wide gates are
audit-wave only (TASKS.md, "并行与文件冲突规则" rules 6-7).

## Batch 1 boundaries

- No DDL and no migrations here. Rust DDL waits for the canonical Prisma DDL
  fixture and the zero-drift gate.
- No Node source, protocol, or schema changes; Node remains the only writer.
- Dependencies are declared per crate. Planned defaults (PLAN.md §1.2) prefer
  rustls-only stacks over OpenSSL. Document any native system dependency in
  this file before adding it.
