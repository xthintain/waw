# WAW — WebUI AI Agent Workspace

WAW is a workspace for building and running AI agents. You create a session, pick a model and the tools
it may use, then watch reasoning, tool calls and results stream in — in the browser, in a terminal, or in
a desktop app. Sessions, plans, memory and workflows persist, and runs survive a dropped connection.

The repository is a pnpm monorepo (`webui-agent-workspace`, currently `v0.5.1`). Internal docs and code
comments are in Chinese; this README is the English entry point.

## Ways to run it

| Surface                                      | What it is                                                                                        | Entry                                               |
| -------------------------------------------- | ------------------------------------------------------------------------------------------------- | --------------------------------------------------- |
| **Web platform** (`services/`, `web/`)       | Multi-user dashboard: chat with streaming runs, sessions, workflow canvas, plugins, settings      | `:8787` (`pnpm start:local`) / `:3000` (prod)       |
| **Terminal agent** (`tui/`, `@waw/tui`)      | Standalone CLI agent with its own in-process kernel — no backend service, talks to the LLM itself | `waw` (`pnpm --filter @waw/tui start`)              |
| **Desktop app** (`desktop/agent-desktop`)    | Tauri 2 shell whose backend is the TUI kernel host; browser-only dev UI available too             | `WAW` app / `http://127.0.0.1:5190/` + host `:5191` |
| **Remote agent** (`native/waw-remote-agent`) | UI-less Go tool plane for remote hosts: SSH-launched stdio, WS reverse-connect, HTTP long-poll    | `pnpm build:remote-agent`                           |

## What is implemented

- **Agent runtime** — an interruptible async generator: token/thinking streaming over WebSocket, tool
  approval through HITL, checkpoints for interrupt/`resume`, and runs that keep going when the browser
  disconnects (reconnect `sync` replays the active run and the half-written message).
- **Tools** — 40+ built-in, domain-namespaced tools (`shell::exec`, `fs::*`, `cmd::apply_patch`,
  `cmd::subagent`, `web::search` / `web::fetch`, `mem::*`, `cmd::plan::*`, `cmd::goal::*`, `workflow::*`,
  `plugin::*`, `bdy::*`, `sandbox::envd`). Built-ins are always in `tools[]`; plugin and MCP tools enter a
  run only after `search_tools` → `load_tools`, so the prompt does not carry every installed tool. The TUI
  runs the same flow under the names `tool::search` / `tool::load`, and goes further by advertising only a
  core built-in set (~49 of ~111 registered) with the rest loaded on demand.
- **Plugins, MCP and skills** — the Plugin Hub installs skill books (`SKILL.md`), MCP servers (stdio/http/sse)
  and plugin packages, classifies each by content, starts MCP processes lazily on first `load_tools` (the
  TUI's `tool::load`) and unloads them after 15 minutes idle. The desktop/TUI plugin contract is a dual-runtime `.plugin.mjs`
  (`tools`/`modules`/`servers` in the kernel half, `ui`/`extras` in the browser half). No plugin ships
  with the desktop app; install one into `~/.waw/tui/plugins/` when you want it.
- **Models** — LLM Hub stores providers and models (file or Prisma). `@waw/llm-compat` speaks
  `openai_chat`, `openai_responses` and `anthropic_messages` (plus a reserved `gemini_native`), with
  per-provider auth strategies and reasoning-effort/sampling dialects. Sessions bind a model.
- **Workflows** — a homegrown graph engine (13 node kinds: `Input*`, `Agent`, `Tool`, `Output`,
  `TextCombine`, `TextTemplate`, `JsonGet`, `Switch`, `Note`), executed per run in a worker subprocess,
  edited on a LiteGraph canvas with ComfyUI-style node contracts (`INPUT_TYPES` / `RETURN_TYPES` /
  `object_info`).
- **Sessions and memory** — three tiers: process memory → Redis (optional) → PostgreSQL, with debounced
  writes, idle-bucket unload after 30 minutes, run checkpoints, and context compaction at 90% of the
  model window.
- **Plan and Goal** — a per-session plan state machine (`active`/`paused`/`done`/`cleared`, authoritative
  file under `.waw/plans/`), HITL-gated plan creation (`cmd::plan::create`; TODO edits apply directly), and
  goal continuation that takes priority over plan continuation.
- **Engineering tree** — in-place snapshots of a workspace with checkout switching between nodes, built on
  the `bdy-core` Go kernel and Baidu Netdisk as the authoritative store (stable `projectId`, resumable
  uploads, sync audit trail, transactional restore).
- **Operations** — `@waw/logger` gives one `requestId` from gateway to worker with layer/detail filters;
  Redis, Nacos, MinIO and Unleash are optional and only needed when enabled.

## Architecture at a glance

The web platform:

```mermaid
flowchart LR
  B[Browser SPA] -->|/api + WS /agent| G[gateway]
  G --> AG[agent-service]
  G --> AU[auth-service]
  AG --> LLM[LLM providers]
  AG --> PG[(PostgreSQL)]
  AG -. optional .-> RD[(Redis)]
  AG --> BDY[bdy-core / Go]
  AG --> WF[workflow worker]
```

The other surfaces share the agent core but not the gateway:

```mermaid
flowchart LR
  TUI[waw CLI] --> LLM[LLM providers]
  DESK[Desktop shell] --> HOST[TUI kernel host :5191]
  HOST --> LLM
  REM[remote agent / Go] -. WS reverse-connect .-> AG[agent-service]
  REM -. HTTP long-poll .-> HOST
```

- `gateway` is the only browser entry: static SPA + `/api` reverse proxy + same-origin `/agent`
  WebSocket, JWT checked before forwarding.
- `agent-service` owns the run loop, tools, plugin hub, LLM hub, workflow engine and persistence
  (Prisma: sessions, memory, runs, LLM, workflows, plugins, workspaces).
- `auth-service` owns local accounts (bcrypt) and JWT access/refresh rotation (refresh hash is SHA-256).
  The OAuth2 endpoints are a stub that reports `OAUTH_UNCONFIGURED`; local accounts are what works today.

`workspace-service` exists as a reserved placeholder only — session/project/memory management has not been
moved there.

## Quick start

Requirements: Node.js >= 20 and pnpm >= 10. The TUI, the desktop shell and their hosts need Node >= 22.13.
Building the desktop shell also needs Rust (`rustup`) and, on Linux, the Tauri system packages (webkit2gtk
and friends); the Go kernels (`bdy-core`, `waw-remote-agent`) need a Go toolchain.

### Web platform (no Docker)

```bash
pnpm install        # if embedded-postgres is skipped: pnpm approve-builds, then install again
pnpm setup          # writes .env, prepares embedded Postgres, prisma db push
pnpm start:local    # Postgres + auth/agent/gateway/web behind one entry proxy
```

Open **http://127.0.0.1:8787/** (entry port is `WAW_ENTRY_PORT`; internal ports are auto-allocated and
recorded in `.waw/runtime.json`). `pnpm stop:local` stops it; data stays in `.waw/pg/`.

### Terminal agent

```bash
pnpm --filter @waw/tui build
pnpm --filter @waw/tui start        # installs/configures nothing; talks to your LLM directly
```

Configure in `~/.waw/tui/config.json` (`apiKey`, `baseUrl`, `model`, `wireFormat`, `reasoningEffort`, …)
or with `WAW_LLM_*` environment variables. With no key the app still starts — you land in the session and
each run fails with one line saying where to add the key, rather than answering from a fake model.
Sessions are JSONL under `~/.waw/tui/sessions/`; `/resume` reopens one.

### Desktop app

```bash
# Linux: build first — the installer only copies a finished release binary —
# then install: binary to ~/.local/bin/WAW, desktop entry, host bundle + extras
pnpm --dir desktop/agent-desktop install --ignore-workspace
pnpm build:bdy-core
pnpm --dir desktop/agent-desktop tauri:build:bin
bash desktop/agent-desktop/scripts/install-local.sh
```

```powershell
# Windows: builds extras, host bundle and shell, then WAW.exe to
# %LOCALAPPDATA%\Programs\WAW + Start Menu shortcut
pwsh -NoProfile -ExecutionPolicy Bypass -File desktop\agent-desktop\scripts\install-desktop-win.ps1
```

```bash
# Browser-only development of the same UI (no Tauri window)
pnpm --dir desktop/agent-desktop install --ignore-workspace   # --ignore-workspace is required
pnpm --dir desktop/agent-desktop dev                          # http://127.0.0.1:5190/
pnpm --filter @waw/tui host                                   # kernel host on :5191
```

The installed app runs a self-contained host bundle from `~/.local/share/waw/host` and the Go binaries
from `~/.local/share/waw/extras/bin`, so it does not depend on a checkout.

## Ports

| Mode                       | Browser / client entry             | Notes                                                                                |
| -------------------------- | ---------------------------------- | ------------------------------------------------------------------------------------ |
| Cross-platform dev         | `http://127.0.0.1:8787/`           | `pnpm start:local`; internals default `18000/18001/18002/18173`                      |
| Linux production (systemd) | `http://127.0.0.1:3000/`           | `pnpm deploy:domain`; gateway also proxies agent `:3001`, auth `:3002`               |
| Windows single machine     | `http://127.0.0.1:8080/`           | `scripts/win/waw-service.ps1`; scheduled task `WAW-Agent-Stack`                      |
| Advanced hot reload        | `http://127.0.0.1:5173/`           | `pnpm dev`; gateway `:3000`, agent `:3001`, auth `:3002`, needs an external Postgres |
| Desktop UI / kernel host   | `http://127.0.0.1:5190/` / `:5191` | Vite dev server proxies `/tui-host`; the Tauri shell supervises `:5191`              |
| Optional infrastructure    | `5432` `6379` `8848` `9001` `4242` | Postgres, Redis, Nacos, MinIO, Unleash via `infra/docker-compose.yml`                |

## Repository layout

pnpm workspace members: `services/*`, `web`, `tui`, `packages/*`. `desktop/` and `native/` are **outside**
the workspace, so root `pnpm -r` does not build or test them.

| Path                              | Role                                                                                               |
| --------------------------------- | -------------------------------------------------------------------------------------------------- |
| `services/gateway`                | Browser entry: SPA, `/api` proxy, `/agent` WS proxy, uploads, JWT guard                            |
| `services/agent-service`          | Run loop, tools, plugin hub, LLM hub, workflow engine, session memory, Prisma schema               |
| `services/auth-service`           | Local accounts, JWT access/refresh rotation                                                        |
| `services/workspace-service`      | Reserved placeholder (README only)                                                                 |
| `web`                             | React + Vite dashboard: `/` `/sessions` `/workflows` `/plugins` `/settings` `/trees` `/trees/chat` |
| `tui`                             | `@waw/tui` — standalone Ink 7 + React 19 CLI agent; `host` / `host:stdio` modes                    |
| `packages/shared-types`           | Wire contracts (`AgentStreamEvent`, `AgentControlMessage`, `WorkflowNode`, …) — change here first  |
| `packages/llm-compat`             | Provider wire formats, auth and presets                                                            |
| `packages/plan-core`              | Pure plan rules shared by TUI and agent-service                                                    |
| `packages/dev-runtime`            | Embedded Postgres + service subprocesses + single entry proxy (`pnpm start:local`)                 |
| `packages/logger`                 | `@waw/logger`: pino, request-id propagation, layer/detail filters, file rotation                   |
| `native/bdy-core`                 | Go engineering-tree / Netdisk kernel, spawned over stdin/stdout JSON-RPC                           |
| `native/waw-remote-agent`         | Go remote tool plane (stdio, WS reverse-connect, HTTP long-poll; no LLM keys)                      |
| `desktop/agent-desktop`           | Tauri 2 + Vite/React shell over the TUI kernel host                                                |
| `desktop/backend`                 | `@desktop/*` capability packages split from agent-service — not installable or runnable yet        |
| `scripts/`, `infra/`, `tools/pdb` | Deploy + smoke scripts, optional Docker/systemd/k8s, an interactive pty debugger                   |
| `docs/`                           | Architecture, principles, deployments, TUI and plan documents (Chinese)                            |

## Commands

| Command                                                                         | What it does                                                                  |
| ------------------------------------------------------------------------------- | ----------------------------------------------------------------------------- |
| `pnpm setup` / `pnpm start:local` / `pnpm stop:local`                           | Cross-platform local path (embedded Postgres, entry `:8787`)                  |
| `pnpm dev`                                                                      | Hot reload with fixed ports, needs an external Postgres                       |
| `pnpm db:init` / `pnpm db:serve`                                                | Ensure Postgres + schema once / keep it running                               |
| `pnpm build` / `pnpm build:backend`                                             | Build every workspace member / only shared types + backend services           |
| `pnpm test`                                                                     | `pnpm -r test` — workspace members only; `@waw/dev-runtime` uses `node:test`  |
| `pnpm lint` / `pnpm typecheck`                                                  | ESLint + module-boundary gate / `tsc` across the workspace                    |
| `pnpm build:bdy-core[:win]` / `pnpm build:remote-agent[:win]`                   | Build the Go kernels (outputs under `native/*/dist/`)                         |
| `pnpm deploy:domain`                                                            | Linux production: build + systemd user units, entry `:3000`                   |
| `pnpm version:show \| next \| bump \| tag`, `pnpm release`                      | SemVer from Conventional Commits                                              |
| `pnpm smoke:slash \| stream \| compress \| format \| remote-agent`              | End-to-end smoke scripts                                                      |
| `pnpm --filter @waw/tui start \| dev \| host \| host:stdio`                     | Run the terminal agent, its hot reload, or the kernel hosts                   |
| `pnpm --dir desktop/agent-desktop dev \| tauri:dev \| build \| tauri:build:bin` | Desktop UI in a browser, native window, UI assets (`tsc` + vite), binary only |

Two caveats worth knowing before you trust a green run:

- `pnpm test` does not reach the Go modules (`go -C native/bdy-core test ./...`) or `desktop/`
  (`agent-desktop` has its own vitest suite; `desktop/backend` has no runner yet). Workflow-runner tests
  want `WORKFLOW_INLINE=1`.
- `pnpm format:check` still flags roughly 60 pre-existing files: CSS under `web/src/styles` and
  `desktop/agent-desktop/src`, smoke/build `.mjs` scripts under `scripts/`, and a few HTML design boards.
  Format only the files you touched; do not run `prettier --write .` over the whole tree.

## Configuration

Environment comes from `.env` (see [`.env.example`](.env.example)); `pnpm start:local` injects
`DATABASE_URL`, internal ports and `REDIS_ENABLED=0` into the children. The essentials:

| Variable                                       | Purpose                                                               |
| ---------------------------------------------- | --------------------------------------------------------------------- |
| `DATABASE_URL`                                 | PostgreSQL connection; embedded Postgres fills it in locally          |
| `REDIS_ENABLED`                                | `0` by default — memory then runs L1 + PostgreSQL only                |
| `UPLOAD_LOCAL_DIR` / `MINIO_*`                 | Attachment storage: local directory (default `data/uploads`) or MinIO |
| `LOG_ENABLED`, `LOG_LEVEL`, `LOG_LAYERS`       | Logging master switch, level and layer allow-list                     |
| `LOG_DETAIL`, `LOG_<LAYER>_DETAIL`, `LOG_FILE` | Detail ceiling, per-layer override, rotated file output               |

Logging follows one contract across gateway, agent-service, auth-service, workflow workers and the web
client: a `requestId` travels from the gateway (`x-request-id`) through HTTP and WS, and each line carries
a layer (`http` `ws` `llm` `run` `tool` `remote` `plugin` `workflow` `db` `auth` `sys`) and a detail level
(`none` … `trace`). So `LOG_LAYERS=run LOG_RUN_DETAIL=trace` isolates one layer, and grepping a
`requestId` shows one operation end to end. The browser reads `VITE_LOG_LEVEL` / `VITE_LOG_LAYERS` /
`VITE_LOG_DETAIL` / `VITE_LOG_UPLOAD` at build time.

## Deployment

- **Linux (systemd user units):** `pnpm deploy:domain` installs `waw-postgres`, `waw-auth-service`,
  `waw-agent-service`, `waw-gateway` and `waw.target`; the browser entry is `http://127.0.0.1:3000/`
  (gateway serves the SPA, `/api` and the same-origin `/agent` WS). Logs go to the user journal. See
  [`docs/deploy-local.md`](docs/deploy-local.md).
- **Windows single machine:** `scripts/win/waw-service.ps1 register` creates the logon task
  `WAW-Agent-Stack`, which starts the stack without a window and restarts crashed dist processes; entry is
  `http://127.0.0.1:8080/`, logs under `logs/win/`.
- **Containers (optional):** `docker compose -f infra/docker-compose.yml up -d` adds Postgres, Redis,
  Nacos, MinIO and Unleash for development. The core register/login/chat path needs a PostgreSQL database —
  `pnpm start:local` embeds one — while Redis, Nacos, MinIO and Unleash stay optional. A production compose
  file also exists under `infra/`. See [`infra/README.md`](infra/README.md).

Deployment restarts the backend and drops WebSockets; wait for the run to finish or refresh afterwards.
Restarting `pnpm start:local` children is enough for local changes.

## Documentation

| Document                                                   | Contents                                                                                  |
| ---------------------------------------------------------- | ----------------------------------------------------------------------------------------- |
| [`docs/architecture.md`](docs/architecture.md)             | Runtime, protocol and data flow: login, streaming runs, memory tiers, uploads, compaction |
| [`docs/project-principles.md`](docs/project-principles.md) | Technology decisions with their rationale (numbered Q entries)                            |
| [`docs/deploy-local.md`](docs/deploy-local.md)             | Local production deployment, ports, troubleshooting                                       |
| [`docs/tui.md`](docs/tui.md)                               | The terminal agent: keys, slash commands, plugins, sessions, hosts                        |
| [`docs/versioning.md`](docs/versioning.md)                 | SemVer policy, tags and what `scripts/version.mjs` rewrites                               |
| [`docs/plans/`](docs/plans/)                               | Engineering plans and post-mortems                                                        |
| [`AGENTS.md`](AGENTS.md), [`CLAUDE.md`](CLAUDE.md)         | Working rules: architecture, boundaries, testing and ports                                |
| [`desktop/CLAUDE.md`](desktop/CLAUDE.md)                   | Scope rules for the two desktop subprojects                                               |

## Status and limits

- Local accounts + JWT are the working auth path; OAuth2 providers are stubbed.
- `workspace-service` is a placeholder and `desktop/backend` cannot be installed or run yet.
- The private monorepo is versioned with Conventional Commits; releases are cut with `pnpm release`.
- No license file is present in this repository.
