# Multi-Workspace Projects Implementation Plan

> **For agentic workers:** Execute task-by-task. Spec: `docs/superpowers/specs/2026-08-15-multi-workspace-projects-design.md`

**Goal:** Codex-like multi-project conversations (A) + multi-folder writable roots with primary (B).

**Architecture:** `WawWorkspaceProject` owns `primaryRoot` + `extraRoots`; sessions reference `workspaceId`; tool context resolves writable roots; sidebar groups by project.

**Tech Stack:** NestJS + Prisma (`waw`) + React sidebar + shared-types

**Spec:** `docs/superpowers/specs/2026-08-15-multi-workspace-projects-design.md`

## Global Constraints

- Feature flag: `WAW_MULTI_WORKSPACE` default on; `0` falls back to global `workspaceRoot`.
- Remote multi-root out of scope; Project may still set default `remoteTargetId`.
- Paths normalized; must stay inside declared roots.

---

### Task 1: Types + Prisma

**Files:**

- Modify: `packages/shared-types/src/index.ts`
- Modify: `services/agent-service/prisma/schema.prisma`
- Modify: `services/agent-service/src/business/session-store.ts`

- [x] Add `WorkspaceProject`, CRUD request types; extend `Session` / `UpdateSessionRequest` / `SessionRuntimeMeta` with workspace fields; extend tool context types if exported.
- [x] Add `WawWorkspaceProject`; `WawSession.workspaceId`.
- [x] Extend `SessionRecord` + `SessionMetaPatch` with `workspaceId`.

### Task 2: Store + resolve + HTTP

**Files:**

- Create: `services/agent-service/src/business/workspaces/resolve-execution-roots.ts`
- Create: `services/agent-service/src/business/workspaces/workspace-projects.store.ts`
- Create: `services/agent-service/src/api/workspaces.controller.ts`
- Modify: `app.module.ts`, gateway proxy, sessions controller/create

- [x] Pure `resolveExecutionRoots({ enabled, project, globalRoot, remoteWorkspaceRoot })`.
- [x] JSON/Prisma-backed project store (file fallback like remote-targets if needed; prefer Prisma).
- [x] CRUD + `POST /workspaces/:id/sessions`.

### Task 3: Wire run context + fs/shell fence

**Files:**

- Modify: `tool-registry.ts` (`writableRoots?: string[]`)
- Modify: `agent.gateway.ts` (inject roots on run)
- Modify: `shell-exec.tool.ts`, `workspace-fs.tools.ts`, `tool-management.tools.ts`, settings eval if needed

- [x] When multi-workspace on and session has project: `sandboxRoot=primary`, `writableRoots=all`.
- [x] Fs/shell accept any root in writableRoots.

### Task 4: Web UI

**Files:**

- Modify: `web/src/services/api.ts`, `SidebarSessionChrome.tsx`, `ui.store.ts`, Chat status bar
- Create: small workspace picker / edit modal as needed

- [x] List projects, group sessions, new session under active project, show primary in chrome.

### Task 5: Tests + docs

- [x] Unit: resolve-execution-roots; project CRUD; shell fence multi-root.
- [x] Update `docs/project-principles.md` + architecture note.
- [x] `pnpm --filter @waw/agent-service test` + typecheck web/agent-service.

### Task 6: P2 polish

- [x] Sidebar create/edit Project modals (replace `window.prompt`).
- [x] `switch_workspace`: HITL set_primary / move_session; flag off → set_global.
- [x] Bootstrap default workspace + attach orphan sessions on `GET /workspaces`.
- [x] Tests for switch/bootstrap/modals + principles/spec status.
