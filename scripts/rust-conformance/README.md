# Rust conformance harness (T012)

Black-box parity harness for the Node → Rust backend rewrite. It runs the same
fixture against a **baseline** URL and a **candidate** URL, compares status,
selected headers, and structurally-normalized JSON / SSE / WebSocket event
sequences, and writes a JSON report containing the exact commands, base URLs,
and schema versions.

## Gate

```bash
bash scripts/rust-conformance/run.sh --self-test
```

The self-test starts two loopback stub servers inside the harness process. It
requires no real Node/Rust service, database, or credential. The gate runs:

1. `cargo test -p waw-conformance` — unit tests plus the end-to-end positive
   self-test and a **negative** run against a deliberately drifting candidate,
   proving the comparator fails when values differ.
2. `cargo run -p waw-conformance -- --self-test` — writes the report and exits
   non-zero on any failed/errored case.

Report path: `rust/target/conformance/self-test-report.json` (override with
`--report PATH` or `WAW_CONFORMANCE_REPORT`). `WAW_CONFORMANCE_COMMAND` is
recorded verbatim under `commands.gate`.

## Real parity run (Phase 1+)

```bash
bash scripts/rust-conformance/run.sh --run \
  --baseline http://127.0.0.1:3001 \
  --candidate http://127.0.0.1:30001 \
  --suite path/to/suite.json \
  --report rust/target/conformance/auth-report.json
```

`--timeout-ms` sets the default per-request deadline; a suite can override it
with `timeoutMs`. Exit codes: `0` all passed, `1` mismatch/error, `2` invalid
usage or fixture.

## Suite format (`waw-conformance-suite/1`)

Committed example: `rust/crates/waw-conformance/fixtures/self-test-suite.json`.
Unknown schema versions, case kinds, keys, or normalization targets are
rejected at load time — a typo cannot silently skip a check.

```jsonc
{
  "schema": "waw-conformance-suite/1",
  "name": "auth",
  "timeoutMs": 5000,
  "normalization": { "schema": "waw-conformance-normalization/1", "jsonRules": [...], "headerRules": [...] },
  "cases": [
    { "kind": "http", "name": "health", "method": "GET", "path": "/health",
      "headers": {}, "jsonBody": {},
      "expected": { "status": 200, "headers": {"content-type": "application/json"}, "jsonBody": {}, "match": "exact" } },

    { "kind": "http-sequence", "name": "auth.flow", "steps": [
      { "name": "register", "method": "POST", "path": "/auth/local/register",
        "jsonBody": { "email": "a@b" }, "capture": { "accessToken": "/accessToken" },
        "expected": { "status": 201, "jsonBody": { "userId": "u1" } } },
      { "name": "me", "method": "GET", "path": "/auth/me",
        "headers": { "authorization": "Bearer {{accessToken}}" },
        "expected": { "status": 200, "jsonBody": { "userId": "u1" } } }
    ] },

    { "kind": "sse", "name": "events", "path": "/events",
      "expected": { "events": [ { "event": "token", "id": "1", "data": {"type": "token"}, "match": "subset" } ] } },

    { "kind": "ws", "name": "agent", "path": "/agent?token={{...}}", "idField": "/callId",
      "send": [ { "type": "run", "prompt": "hi" } ],
      "expected": { "events": [ { "event": "tool_call", "id": "session", "data": {"type": "tool_call"} } ] } }
  ]
}
```

- `jsonBody` is compared after normalization. `match: "exact"` (default)
  requires the same key set; `"subset"` checks only the keys the fixture names.
  Stream event data defaults to subset.
- `capture` stores a string value from the **raw** response body into
  `{{variable}}` for later steps in the same sequence.
- Selected response headers are the keys of `expected.headers`; `null` means
  "must be present, value is normalized/generated".
- SSE ids come from the `id:` field. WS ids come from `idField` (a JSON
  pointer); WS event names come from the JSON `type` field.

## Normalization allow-list (`waw-conformance-normalization/1`)

Only values the server generates per request may differ between baseline and
candidate:

| kind         | allowed JSON terminal keys                        | allowed headers              |
| ------------ | ------------------------------------------------- | ---------------------------- |
| `request-id` | `requestId`                                       | `x-request-id`, `request-id` |
| `uuid`       | `requestId`, `uuid`                               | `x-request-id`               |
| `token`      | `accessToken`, `refreshToken`, `token`, `idToken` | _(none in v1)_               |

Rules are explicit JSON pointers / header names; anything else is rejected.
Distinct values map to numbered placeholders (`<token:1>`, `<token:2>`, …) with
one registry per side, so cross-event consistency is still checked. Fixture
expectations are evaluated on each side **before** the baseline/candidate
comparison, so identical drift on both sides still fails.

**Report hygiene:** observations and request records are normalized before they
enter the report; `Authorization` / `Cookie` / `X-Api-Key` values are
`<redacted>`, and `?token=` query values are redacted. Raw JWTs, refresh tokens,
and passwords are never written.

## Batch 1 limitations

- `http://` only. HTTPS/TLS needs a dependency, which would rewrite
  `rust/Cargo.lock` (T001-owned); TLS origins are rejected explicitly.
- No live Node/Rust service or DB is contacted. Real parity suites land with
  Phase 1.
- WebSocket binary frames are rejected: the `/agent` contract is JSON text.
- Report timestamps are Unix epoch milliseconds; durations are milliseconds.

## Layout

```
rust/crates/waw-conformance/
  src/json.rs        dependency-free JSON (order-preserving, structural equality)
  src/http.rs        HTTP/1.1 client (Content-Length, chunked, EOF, line reader)
  src/sse.rs         EventSource parser / collector
  src/ws.rs          RFC 6455 client (handshake, masking, fragmentation, ping)
  src/codec.rs       SHA-1 + Base64 for the handshake
  src/normalize.rs   finite versioned allow-list + placeholder registry
  src/suite.rs       fixture model and validation
  src/compare.rs     bounded structural diffs
  src/harness.rs     case execution and report assembly
  src/stub.rs        loopback HTTP/SSE/WS stubs used by the self-test
  src/self_test.rs   self-test orchestration
```
