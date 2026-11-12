# Desktop stability scenarios

Real-machine scenarios for `desktop/agent-desktop` + the TUI host
(`tui/src/host/`). They drive the host over its real HTTP/SSE surface — the same
calls the desktop makes — against a fake OpenAI-chat endpoint, so a run is
deterministic and costs no tokens.

Everything lives in a scratch root (`STAB_DIR`, default
`/tmp/waw-desktop-stability`): its own config dir, workspace, logs and host
port. The developer's own host (5191) is never touched.

## Setup

```bash
pnpm --filter @waw/tui build                     # the harness runs tui/dist
node scripts/desktop-stability/fake-llm.mjs &    # :5302, logs under STAB_DIR/logs
node scripts/desktop-stability/start-host.mjs    # :5301, pid in STAB_DIR/logs/host.pid
```

Ports and paths are env-overridable: `STAB_DIR`, `STAB_REPO`, `STAB_HOST_PORT`,
`STAB_LLM_PORT`, `STAB_HOST_PID`. `SUMMARY_DELAY_MS` (default 8000) is how long
the fake compaction summary sleeps — that is what makes the blocking strip
observable.

## Scenarios

| name        | what it proves                                                                                                                                                                                                                                        |
| ----------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `soak`      | 25 turns in one session: every turn ends `done`, no lost user/assistant message in the JSONL, /health stays responsive, RSS recorded                                                                                                                  |
| `compact`   | soft threshold (85%) — the next turn blocks on the background summary (`blocking: true`), then continues in the same turn; the UI transcript keeps every turn while the model history folds into one summary                                          |
| `interrupt` | a streaming turn is cancelled in ~10 ms with its partial text persisted; a turn **blocked on compaction** is cancelled too, and the summary request is aborted with it                                                                                |
| `reconnect` | the SSE stream is dropped mid-run, the run survives, `?after=<seq>` replays exactly the missed frames (no gap, no duplicate), `?after=-1` replays nothing                                                                                             |
| `parallel`  | two conversations at once; a busy session answers 409 `busy`; cancelling one leaves the other alone; each JSONL holds only its own turns                                                                                                              |
| `memory`    | 60 turns + 30 one-turn sessions, RSS sampled; used to spot unbounded growth                                                                                                                                                                           |
| `restart`   | clean `/shutdown` → start (app_state, session list, transcript survive) and a `SIGKILL` mid-run (JSONL stays parseable, the stale run is repaired on boot, the text streamed so far is recovered from its `{draft}` line, the conversation continues) |

## Run

```bash
node scripts/desktop-stability/scenarios.mjs                  # all, in this order
node scripts/desktop-stability/scenarios.mjs soak compact     # a subset
```

Each scenario prints its own JSON result. The desktop UI half of the run is not
scripted: point the dev server at the scratch host and restart it by hand —

```bash
VITE_TUI_HOST_PROXY=http://127.0.0.1:5301 pnpm --dir desktop/agent-desktop exec \
  vite --host 127.0.0.1 --port 5300 --strictPort
```

then send a message, `POST /shutdown` the host, wait, and start it again. What to
look for: the “TUI 宿主未响应” banner while it is down, the transcript staying on
screen and reloading from disk unchanged afterwards, and no duplicated turns.

## Cleanup

```bash
kill $(cat /tmp/waw-desktop-stability/logs/host.pid)
pkill -f 'desktop-stability/fake-llm.mjs'
```
