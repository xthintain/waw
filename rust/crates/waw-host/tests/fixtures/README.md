# Node stdio transcript fixtures

The host stdio protocol is **newline-delimited JSON** (`HostInbound` /
`HostOutbound` in `tui/src/host/protocol.ts`), never the 4-byte big-endian frame
used by `waw-tools` / `bdy-core`.

## Files

| File                           | What it is                                                                                                                              |
| ------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------- |
| `node-stdio-capture-raw.jsonl` | Exact stdout of a real Node `stdio-host` run, captured 2026-12-13 on `main`. Evidence for the direct responses; kernel events included. |
| `node-stdio-inbound.jsonl`     | The client lines replayed by `tests/stdio.rs` (valid JSONL).                                                                            |
| `node-stdio-outbound.jsonl`    | The direct host responses expected for those lines, in order.                                                                           |

## Capture command

The host was run from this repository against an empty, temporary config and
workspace so no user plugins, skills or sessions were involved:

```bash
tmp=$(mktemp -d)
mkdir -p "$tmp/ws" "$tmp/skills"
printf '%s\n' '{"type":"ping"}' '{"type":"mystery","payload":1}' \
  '{"type":"set_reasoning","effort":"high"}' '{"type":"compact"}' > "$tmp/in.jsonl"
TUI_CONFIG_DIR="$tmp" WAW_WS_ROOT="$tmp/ws" WAW_TUI_SKILLS_DIR="$tmp/skills" \
  node --import ./tui/node_modules/tsx/dist/loader.mjs \
  tui/src/host/stdio-host-entry.ts < "$tmp/in.jsonl" > node-stdio-capture-raw.jsonl
```

A second capture (all remaining command types, including a `run` with no API
key configured) supplied the `ok run` / `ok queue` / `ok respond` / `ok cancel`
/ `ok new_session` / `ok set_module` shapes. Its kernel events carry random
session ids and timestamps, so they are not committed; the direct response
forms are in the replay fixture.

## What the replay fixture keeps and drops

The replay fixture is **derived**, not a byte-for-byte capture, for two
reasons:

- This crate has no kernel yet, so `event` lines (`metrics`, `pluginStatus`,
  `context_stats`, `block`, `run_started`, …) cannot be reproduced. Only the
  one-line direct response to each command is compared.
- `ready` appears after the kernel's first events in the raw capture; the
  skeleton writes it before reading stdin. The replay transcript therefore puts
  `ready` first, which is also the order a client observes for these commands
  (Node only starts handling lines after `session.ready`).

Captured lines keep their exact bytes. The derived lines follow
`stdio-host.ts`:

- `run` / `queue` / `respond` / `cancel` / `new_session` /
  `set_reasoning` → `{"type":"ok","op":"<op>"}`
- `compact` → `{"type":"ok","op":"compact","result":null}`
- `set_module` → `{"type":"ok","op":"set_module","result":{"ok":true}}`; an
  adapter whose optional method returns nothing omits `result`
- unknown tag → `{"type":"error","message":"unknown type","op":"<tag>"}`
- invalid JSON → `{"type":"error","message":"invalid json"}`

## Known skeleton deviation

Node forwards absent fields as `undefined` (`feed.respond(msg.id, msg.answer)`);
the typed Rust host answers `{"type":"error","message":"invalid frame",
"op":"<tag>"}` for a recognized tag whose required fields are missing. This is
covered by `tests/stdio.rs` and must be reconciled before the host replaces
Node.
