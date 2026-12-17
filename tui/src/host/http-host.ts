/**
 * HTTP + SSE host for agent-desktop.
 *
 *   GET  /health
 *   GET  /events          (text/event-stream; `?after=<seq>` or Last-Event-ID replays)
 *   POST /run             { prompt, sessionId?, model?, modelId?, provider?, baseUrl?, apiKey?,
 *                           wireFormat?, reasoningEffort?, attachmentIds? }
 *   POST /attachments     raw bytes (`?filename=`; Content-Type declares the type)
 *   GET  /attachments     stored attachment index
 *   GET  /attachments/:id the stored bytes
 *   DELETE /attachments/:id
 *   POST /queue           { text, sessionId? }
 *   POST /respond         { id, answer, sessionId? }
 *   GET  /present/:hitlId/:itemId  gallery card preview (fenced, request-scoped)
 *   POST /cancel          { sessionId? }
 *   POST /new-session     { projectId?, title? } — allocates id + meta row
 *   POST /compact         { sessionId? }
 *   POST /reasoning       { effort, sessionId? }
 *   POST /goal            { action: pause|resume|activate|clear, sessionId? }
 *   GET  /goal            ?sessionId= — the current goal (`null` when none/cleared)
 *   GET  /sessions/history  { id, limit?, before? } — backwards pagination
 *   GET  /workflow/templates     stored graphs
 *   POST /workflow/templates     { name, description?, prompt, resources? } — save
 *   POST /workflow/templates/update { id, name?, description?, prompt?, resources? }
 *   POST /workflow/templates/delete { id } — a pristine built-in answers 409
 *   GET  /workflow/runs          ?sessionId= (in-memory, newest first)
 *   POST /workflow/run           { templateId | prompt, sessionId?, resources? }
 *   POST /workflow/runs/cancel   { runId }
 *   GET  /spec/index      ?feature=&sessionId= — spec map or one feature
 *   GET  /spec/read       ?feature=&artifact=&file=&section=&offset=&maxChars=
 *   POST /spec/write      { sessionId, feature?, artifact?, section?, content, mode?, stage? }
 *   POST /spec/create     { sessionId, name, description?, stage? }
 *   POST /spec/contract   { sessionId, feature?, file, content, mode? }
 *   POST /spec/task       { sessionId, feature?, taskId, done? }
 *   GET  /plan                   ?sessionId=
 *   POST /plan/create            { objective, kind?, title?, sessionId? }
 *   POST /plan/todo              { op: add|update|delete, … }
 *   POST /plan/status            { status }
 *   GET  /design-tree            ?sessionId=
 *   POST /design-tree/reject     { nodeId, note? }
 *   GET  /modules
 *   POST /modules         { id, enabled }
 *   GET  /tools
 *   POST /tool-guidance        { name, usage } — built-in tool's usage note ("" clears)
 *   POST /tool-guidance/polish { name?, text } — rewrite the draft with the default model
 *   GET  /skills/builtin                 shipped skill books, editable rows
 *   GET  /skills/builtin/:id             one book in full (edit + shipped text)
 *   POST /skills/builtin/:id             { text } — save the edit; "" restores
 *   POST /skills/builtin/:id/restore     drop the edit
 *   POST /skills/builtin/polish          { id?, text } — rewrite the body, keep frontmatter
 *   GET  /plugins
 *   GET  /plugin-files
 *   GET  /plugin-source/:name
 *   GET  /plugin-modules/:file   raw ESM (plugin + sibling helpers)
 *   POST /plugins/control   { name, op: enable|disable|reload }   (plugin files)
 *   POST /plugin-servers/control { id, op: toggle|remove|reload } (hub servers)
 *   POST /plugin-servers  { id, name, transport, command?, args?, url?, autoLoad? }
 *                         declare a server; loopback only (it spawns a process)
 *   GET  /plugin-market/search?q=&sources=github,clawhub&limit=
 *   POST /plugin-market/resolve  { source, ref, version?, subdir? }
 *   POST /plugin-market/install  { source, ref, version?, subdir?, name?, description? }
 *   GET  /sessions
 *   POST /sessions/meta   { id, projectId?, title?, pinned?, archived? }
 *   POST /sessions/delete { id } — drop meta row + JSONL body
 *   GET  /projects
 *   POST /workspace       { location } — ssh://host/path, or empty to clear
 *   POST /remote/home     { host } — remote $HOME via waw-remote-agent RPC
 *   POST /remote/list-dir { host, path } — list remote dir via RPC
 *   GET  /remote/workspaces/status  cached remote-agent health (no spawn)
 *   POST /remote/workspaces/probe   { location } — open + verify the remote agent
 *   POST /remote/agents/register  { agentId, token, workspace?, hostname? }
 *   GET  /remote/agents/poll      ?agentId=&token=&wait=  — long poll for RPC
 *   POST /remote/agents/reply     { agentId, token, responses[] }
 *   GET  /remote/agents           online agents (loopback UI)
 *   GET  /ssh/discover    scan ~/.ssh/config + private keys; upsert hosts into meta.sqlite
 *   GET  /ssh/settings    profile + passphrase + known hosts from meta.sqlite
 *   POST /ssh/settings    { profile?, passphrase? } — auto-persist from desktop
 *   POST /ssh/passphrase  push unlock secret to bridge (+ persist)
 *   POST /projects        MetaProject upsert
 *   POST /projects/delete { id, deleteSessions?: boolean }
 *   POST /meta/sync       rebuild session meta from JSONL headers
 *   POST /resume          { id, continue?, modelId?, reasoningEffort? } — loads JSONL body (lazy);
 *                         `continue: true` also continues the stopped turn
 *   GET  /run-state       ?sessionId= — the live/parked run (web agent's `sync`)
 *   POST /regenerate      { sessionId?, model?, modelId?, baseUrl?, apiKey?, wireFormat?,
 *                           reasoningEffort? } — re-run the last user turn
 *   GET  /llm
 *   GET  /llm/models      what the ACTIVE provider offers (live probe)
 *   GET  /panel-settings  the runtime's shell/leading/theme/compaction settings
 *   POST /llm             applyLlm patch
 *   POST /llm/probe-models  { baseUrl, apiKey?, wireFormat?, authStrategy? }
 *   GET  /parallel/all    every child session across parents (loaded states)
 *   POST /reconfigure     ConfigPatch
 *
 * Default listen: 127.0.0.1:5191 (WAW_TUI_HOST_PORT).
 */
import { appendFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { createHostSession } from './session.js'
import {
  buildRestartReport,
  createHostRestartController,
  resumeRestartWake,
} from './host-restart.js'
import { EventHub, type HostFrame } from './event-hub.js'
import {
  BodyTooLargeError,
  applyCors,
  configuredHostToken,
  isAllowedHost,
  isAllowedOrigin,
  isCrossSiteRequest,
  isHostTokenAuthorized,
  isLoopbackRequest,
  isNonLoopbackBind,
  readJson,
  sendJson,
} from './http-io.js'
import { HOST_PROTOCOL, HOST_SERVICE } from './host-identity.js'
import { handleRemoteRoutes } from './remote-routes.js'
import { handleWorkflowRoutes, type WorkflowModuleApi } from './workflow-routes.js'
import { handlePlanRoutes } from './plan-routes.js'
import { handleDesignTreeRoutes } from './design-tree-routes.js'
import type { DesignService } from '../plugins/design-tree/service.js'
import type { PlanService } from '../plugins/plan/service.js'
import { handleAssetRoutes } from './asset-routes.js'
import { handlePluginRoutes } from './plugin-routes.js'
import { handleBuiltinSkillRoutes } from './builtin-skill-routes.js'
import { handleGuidanceRoutes } from './guidance-routes.js'
import { handleGithubDiscoverRoutes } from './github-discover-routes.js'
import { handleSkillRoutes } from './skill-routes.js'
import { setDefaultGithubConfigDir } from '../github-discover/index.js'
import { handleWorkspaceRoutes } from './workspace-routes.js'
import { handleRunRoutes } from './run-routes.js'
import { handleParallelRoutes } from './parallel-routes.js'
import { handleTaskRoutes } from './task-routes.js'
import { handleSchedulerRoutes } from './scheduler-routes.js'
import { handleSpecRoutes } from './spec-routes.js'
import { handleReportRoutes } from './report-routes.js'
import { handleStateRoutes } from './state-routes.js'
import { handleTreeRoutes } from './bdy/bdy-routes.js'
import { handleNetdiskRoutes } from './bdy/bdy-netdisk-routes.js'
import { TimelineService } from './bdy/bdy-timeline.js'
import { GitWatcher } from './bdy/bdy-git-watch.js'
import { BdyService } from './bdy/bdy-service.js'
import { bdyNetdiskPort } from './bdy/bdy-netdisk-port.js'
import { bdyTreePort } from './bdy/bdy-tree-port.js'
import { bdyCoreFor } from './bdy/bdy-core.js'
import { WawTools } from './native-tools/waw-tools.js'
import { WawToolsShellJobs } from './native-tools/native-shell-job.js'
import { NativeBdyTransport } from './native-tools/native-bdy.js'
import { nativeToolRuntimeMode } from '../agent/tools/desktop/native-runtime.js'
import type { TaskRegistry } from '../agent/task-registry.js'
import type { Scheduler } from '../agent/scheduler.js'
import type { SpecModuleApi } from '../plugins/spec/index.js'
import {
  getRemoteWorkspace,
  hydrateSessionWorkspaces,
  localRootFor,
  localWorkspace,
  setWorkspacePersister,
} from '../agent/session-workspace.js'
import { bindRemoteStatusBroadcast, handleRemoteStatusRoutes } from './remote-status-routes.js'
import { hydrateBridgePassphrase, loadRemoteBridge } from './bridge.js'
import type { HostDeps } from './host-deps.js'
import type { RemoteAgentHub } from '../remote/hub.js'
import { loadConfig, repairPersistedProviders, type ConfigPatch } from '../config/index.js'
import { resolveLlm } from '../agent/llm.js'
import {
  deleteWorkspaceBinding,
  listMetaSessions,
  listWorkspaceBindings,
  putWorkspaceBinding,
  syncMetaSessionsFromJsonl,
} from '../local/meta-db.js'
import { repairStaleRuns, type RepairedRun } from '../local/history.js'
import { readPlan } from '../plugins/plan/store.js'
import { restorePlanSnapshots } from '../plugins/plan/snapshot.js'
import { restoreDesignSnapshots } from '../plugins/design-tree/snapshot.js'
import { applyHostEnv } from './host-env.js'

applyHostEnv()

const PORT = Number(process.env.WAW_TUI_HOST_PORT || 5191)
const HOST = process.env.WAW_TUI_HOST_BIND || '127.0.0.1'
// Before the first loadConfig: drop ccs-claude aliases stored on a non-Anthropic
// row so the next request cannot select that 404 combo. No-op when nothing changed.
repairPersistedProviders()
const hostConfig = loadConfig()
const configDir = hostConfig.configDir
/** The kernel's workspace: the root `.waw/plans` and `.waw/goals` hang off. */
const workspaceRoot = hostConfig.workspaceRoot
/** Identifies this process. A desktop event stream from an older process will not match. */
const INSTANCE = `${process.pid}-${Date.now()}`

/**
 * One bdy-core child serves the project timeline, the netdisk login AND the
 * `bdy::*` tools: the Go side serialises calls process-wide, so a second child
 * would only add a second lock (and a second copy of the credential file's
 * in-memory state).
 *
 * Created BEFORE the session, because the session hands the kernel a view of it.
 */
const nativeTools = new WawTools()
const nativeShell = new WawToolsShellJobs(nativeTools)
const nativeBdy =
  process.platform !== 'win32' && nativeToolRuntimeMode() === 'rust' && nativeTools.available()
    ? new NativeBdyTransport(nativeTools, configDir)
    : undefined
const bdyCore = bdyCoreFor(configDir, nativeBdy)
const bdyService = new BdyService(bdyCore)
setDefaultGithubConfigDir(configDir)
const session = createHostSession(undefined, {
  bdy: bdyNetdiskPort(bdyService),
  nativeTools,
  nativeShell,
  // The tree pack is added to the tool surface per conversation: only a local
  // project that carries `.bdynd` advertises it.
  tree: bdyTreePort({
    service: bdyService,
    configDir,
    // Bound after the TimelineService exists (same forward reference as
    // `hostRestart`); nothing calls it during construction.
    assertNoLiveRuns: (root, exceptSessionId) => timeline.assertNoLiveRuns(root, exceptSessionId),
  }),
  // Archived conversations live in the meta cache; `session::search_context`
  // asks rather than guessing (it used to report `archived: false` always).
  archivedSessions: () => {
    try {
      return new Set(
        listMetaSessions(configDir)
          .filter((row) => row.archived)
          .map((row) => row.id),
      )
    } catch {
      return new Set<string>()
    }
  },
  // The controller cannot exist before the session (it reads the session's run
  // and task state), and the session cannot exist without the port — the port's
  // methods are the only thing handed over eagerly, so the forward reference
  // below is safe: nothing calls it during construction.
  hostRestart: {
    restart: (input) => restartControl.restart(input),
  },
})
/**
 * `host::restart`. The plugin system is assembled at boot, so reloading it
 * means replacing this process: the controller refuses while other work is in
 * flight, arms a detached supervisor and exits. The replacement claims the
 * intent and answers the tool call this process died inside (host-restart.ts).
 */
const restartControl = createHostRestartController({
  configDir,
  port: PORT,
  instance: INSTANCE,
  pid: process.pid,
  entry: process.argv[1] ? resolve(process.argv[1]) : '',
  liveRuns: async () => (await session.feed.liveRuns?.()) ?? [],
  runningTasks: () =>
    (session.feed.moduleApi<TaskRegistry>('tasks')?.list() ?? [])
      .filter((task) => task.status === 'running')
      .map((task) => task.command),
  shutdown: () => shutdown('host::restart', 0),
})
const sseClients = new Set<ServerResponse>()
/**
 * Sequence numbers + replay + delta coalescing. The desktop reconnects with
 * `?after=<last seq>` (or the standard `Last-Event-ID` header) and gets the turn
 * it missed instead of starting from "now".
 */
const hub = new EventHub()
/**
 * Commits in a project are timeline nodes, so the open tree has to hear about
 * them. The watcher syncs after Git changes and publishes `tree_changed` on the
 * same channel snapshots use.
 */
const gitWatcher = new GitWatcher({
  sync: (root) => bdyService.syncTree(root),
  publish: (event) => hub.publish(event),
  log: (line) => process.stderr.write(`${line}\n`),
})
/**
 * Project timeline: snapshots of a project's files paired with the
 * conversation they were taken from. It drives `native/bdy-core` through a
 * stdio child of this host — no gateway, no agent-service.
 */
const timeline = new TimelineService({
  configDir,
  feed: session.feed,
  service: bdyService,
  defaultRoot: workspaceRoot,
  onTreeListed: (root) => gitWatcher.ensure(root),
})

/**
 * Workspace bindings must outlive a host restart. They used to live only in
 * process memory, so re-opening a conversation after the shell restarted sent
 * its tools back to the host's cwd — the files looked like they had vanished.
 */
function hydrateBindings(): void {
  try {
    const rows = listWorkspaceBindings(configDir).filter(
      (row) => row.root && (row.kind === 'local' || Boolean(row.sshHost)),
    )
    const loaded = hydrateSessionWorkspaces(
      rows.map((row) => ({
        sessionId: row.sessionId,
        binding:
          row.kind === 'remote'
            ? { kind: 'remote' as const, sshHost: String(row.sshHost), root: row.root }
            : localWorkspace(row.root),
      })),
    )
    if (loaded > 0) {
      process.stderr.write(`[tui-host] hydrated ${loaded} workspace binding(s)\n`)
    }
  } catch (err) {
    process.stderr.write(
      `[tui-host] workspace bindings skipped: ${err instanceof Error ? err.message : String(err)}\n`,
    )
  }
  setWorkspacePersister((sessionId, next) => {
    try {
      if (!next) {
        deleteWorkspaceBinding(configDir, sessionId)
        return
      }
      putWorkspaceBinding(configDir, {
        sessionId,
        kind: next.kind,
        root: next.root,
        sshHost: next.kind === 'remote' ? next.sshHost : null,
        updatedAt: Date.now(),
      })
    } catch (err) {
      process.stderr.write(
        `[tui-host] workspace binding not saved: ${err instanceof Error ? err.message : String(err)}\n`,
      )
    }
  })
}
hydrateBindings()

function writeSse(res: ServerResponse, event: unknown, seq?: number): void {
  res.write(`${seq === undefined ? '' : `id: ${seq}\n`}data: ${JSON.stringify(event)}\n\n`)
}

function writeFrame(res: ServerResponse, frame: HostFrame): void {
  writeSse(res, frame.event, frame.seq)
}

/** A ping is liveness, not conversation state: it is not buffered or replayed. */
function broadcastPing(event: unknown): void {
  for (const res of sseClients) {
    try {
      writeSse(res, event)
    } catch {
      sseClients.delete(res)
    }
  }
}

session.subscribe((event) => {
  hub.publish(event)
})

const pingTimer = setInterval(() => {
  broadcastPing({ type: 'host', state: 'ready', instance: INSTANCE })
}, 4_000)
pingTimer.unref()

// Load the bridge once at boot (import only — it spawns nothing) so an agent
// that dies while nobody is asking can still turn its dot red.
void loadRemoteBridge()
  .then((bridge) => bindRemoteStatusBroadcast(bridge, broadcastPing))
  .catch(() => undefined)

// A restore interrupted by the previous host dying leaves files and transcript
// split until this runs. It only stat's journal files, and failures are
// contained per project, so it never delays the port coming up.
void timeline.recoverPending().catch(() => undefined)

/**
 * A trusted control-plane peer: loopback, or a remote request authenticated by
 * the configured `WAW_HOST_TOKEN`. The central gate has already refused every
 * unauthorized request before a route sees this value.
 */
function isLoopback(req: IncomingMessage): boolean {
  if (isLoopbackRequest(req)) return true
  const token = configuredHostToken()
  if (!token) return false
  try {
    const url = new URL(req.url || '/', `http://${HOST}:${PORT}`)
    return isHostTokenAuthorized(req, url, token)
  } catch {
    return false
  }
}

async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
  const url = new URL(req.url || '/', `http://${HOST}:${PORT}`)
  const path = url.pathname.replace(/\/+$/, '') || '/'

  // Applied to every answer: CORS only echoes an origin from the whitelist.
  applyCors(req, res, { port: PORT })
  if (isCrossSiteRequest(req)) {
    sendJson(res, 403, { ok: false, message: 'cross-site request not allowed' })
    return
  }
  if (!isAllowedHost(req.headers.host, { bind: HOST })) {
    sendJson(res, 403, { ok: false, message: 'host not allowed' })
    return
  }
  if (!isAllowedOrigin(req.headers.origin, { port: PORT })) {
    sendJson(res, 403, { ok: false, message: 'origin not allowed' })
    return
  }

  if (req.method === 'OPTIONS') {
    res.writeHead(204)
    res.end()
    return
  }

  // `/health` is the shell's liveness probe: answer it with the minimum identity
  // payload before the token gate, before any business route, and before
  // `session.ready` (a slow plugin boot must not hide readiness).
  if (req.method === 'GET' && path === '/health') {
    sendJson(
      res,
      200,
      {
        ok: true,
        ready: true,
        instance: INSTANCE,
        service: HOST_SERVICE,
        protocol: HOST_PROTOCOL,
        pid: process.pid,
      },
      { Connection: 'close' },
    )
    return
  }

  // Unified control-plane auth: an optional shared token gates every route,
  // and a widened (non-loopback) bind without a token accepts only loopback
  // peers. Refusals are explicit so the caller can tell why.
  const hostToken = configuredHostToken()
  if (hostToken) {
    if (!isHostTokenAuthorized(req, url, hostToken)) {
      sendJson(res, 403, { ok: false, message: 'host token required' })
      return
    }
  } else if (isNonLoopbackBind(HOST) && !isLoopbackRequest(req)) {
    sendJson(res, 403, {
      ok: false,
      message: 'non-loopback access requires WAW_HOST_TOKEN',
    })
    return
  }

  // Desktop-owned durable state (model catalog, session model bindings) does
  // not depend on the kernel or plugins booting, so it answers before
  // `session.ready`: a slow plugin start must not hide the user's models.
  if (await handleStateRoutes(req, res, url, { configDir, loopback: isLoopback(req) })) {
    return
  }

  // A supervised stop request. The shell asks for this before sending signals
  // so the host can dispose children (bdy-core, MCP servers, shell jobs) in
  // process order instead of leaving them to a process-group kill.
  if (req.method === 'POST' && path === '/shutdown') {
    if (!isLoopback(req)) {
      sendJson(res, 403, { ok: false, message: 'loopback only' })
      return
    }
    sendJson(res, 202, { ok: true, stopping: true })
    setTimeout(() => void shutdown('requested'), 20)
    return
  }

  await session.ready
  const feed = session.feed
  const deps: HostDeps = {
    session,
    hub,
    sseClients,
    INSTANCE,
    configDir,
    workspaceRoot,
    broadcastPing,
    writeSse,
    writeFrame,
    loadRemoteBridge,
  }
  if (await handleAssetRoutes(req, res, url, deps, { loopback: isLoopback(req) })) return
  if (await handlePluginRoutes(req, res, url, deps, { loopback: isLoopback(req) })) return
  // ---- tool guidance (settings → 工具与权限) -----------------------------
  // The note is model-facing text; polishing it with the default model is the
  // only outbound copy, and a missing key is a refusal — there is no model to
  // fall back to.
  if (
    await handleGuidanceRoutes(req, res, url, {
      configDir,
      loopback: isLoopback(req),
      inventory: () => feed.toolInventory?.() ?? [],
      provider: () => {
        const cfg = loadConfig(process.env, configDir)
        if (!cfg.llm.apiKey) {
          return { ok: false as const, reason: '未配置默认模型的 API Key，无法润色' }
        }
        // A note is a paragraph, not a brainstorm: low temperature keeps the
        // rewrite close to the draft instead of inventing a new voice.
        return {
          ok: true as const,
          provider: resolveLlm({ ...cfg, llm: { ...cfg.llm, temperature: 0.2 } }),
        }
      },
    })
  ) {
    return
  }
  // ---- builtin skill books (settings → 内置 Skill) -----------------------
  // Both the read and the write are loopback-only: the payload is the whole
  // SKILL.md, not the one-line row `/plugins` already serves. The save lands in
  // `.edited/`, so the shipped file survives the next upgrade.
  if (
    await handleBuiltinSkillRoutes(req, res, url, {
      loopback: isLoopback(req),
      list: () => feed.builtinSkills?.() ?? [],
      read: (id) => feed.readBuiltinSkill?.(id) ?? null,
      save: async (id, text) => (await feed.saveBuiltinSkill?.(id, text)) ?? null,
      provider: () => {
        const cfg = loadConfig(process.env, configDir)
        if (!cfg.llm.apiKey) {
          return { ok: false as const, reason: '未配置默认模型的 API Key，无法润色' }
        }
        // Prose editing, not brainstorming: a low temperature keeps the rewrite
        // faithful to steps and commands the book already contains.
        return {
          ok: true as const,
          provider: resolveLlm({ ...cfg, llm: { ...cfg.llm, temperature: 0.2 } }),
        }
      },
    })
  ) {
    return
  }
  if (await handleSkillRoutes(req, res, url, deps, { loopback: isLoopback(req) })) return
  if (
    await handleGithubDiscoverRoutes(req, res, url, {
      configDir,
      loopback: isLoopback(req),
    })
  ) {
    return
  }
  if (await handleWorkspaceRoutes(req, res, url, deps, { loopback: isLoopback(req) })) return
  if (
    await handleRemoteStatusRoutes(req, res, url, {
      loadRemoteBridge,
      hydratePassphrase: hydrateBridgePassphrase,
      configDir,
      broadcastPing,
      loopback: isLoopback(req),
    })
  ) {
    return
  }
  if (await handleParallelRoutes(req, res, url, deps, { loopback: isLoopback(req) })) return
  if (await handleRunRoutes(req, res, url, deps, { loopback: isLoopback(req) })) return

  // ---- background tasks -------------------------------------------------
  // The registry is the bundled `tasks` module's api; with the module off the
  // routes answer 503 rather than an empty list, because "no tasks" and "you
  // turned the panel off" are different states.
  if (
    await handleTaskRoutes(req, res, url, {
      api: () => feed.moduleApi<TaskRegistry>('tasks'),
      loopback: isLoopback(req),
    })
  ) {
    return
  }

  // ---- scheduled tasks --------------------------------------------------
  // Same module rule as `/tasks`: the schedule belongs to the bundled
  // `scheduler` module, and "you turned it off" must not read as "no tasks".
  if (
    await handleSchedulerRoutes(req, res, url, {
      api: () => feed.moduleApi<Scheduler>('scheduler'),
      loopback: isLoopback(req),
    })
  ) {
    return
  }

  // ---- spec index (spec-kit) --------------------------------------------
  // Read-only: the panel shows the map and one section; writes stay with the
  // model's per-capability `spec::*` tools or the user's editor.
  if (
    await handleSpecRoutes(req, res, url, {
      api: () => feed.moduleApi<SpecModuleApi>('spec'),
      rootFor: (sessionId) => {
        const remote = getRemoteWorkspace(sessionId)
        if (remote) {
          return {
            error: `spec 只作用于本地工作区；该会话绑定 ssh://${remote.sshHost}${remote.root}`,
          }
        }
        return { root: localRootFor(sessionId, workspaceRoot) }
      },
      enabled: () => feed.isModuleEnabled?.('spec') !== false,
      loopback: isLoopback(req),
    })
  ) {
    return
  }

  // ---- report pane -------------------------------------------------------
  // Read-only: the pane is written by the BUILT-IN `ui::report` tool. No
  // module gate, because no plugin is involved.
  if (await handleReportRoutes(req, res, url, { loopback: isLoopback(req) }, workspaceRoot)) {
    return
  }

  // ---- project timeline (bdy-core) --------------------------------------
  // Loopback only: a restore replaces the project's working tree.
  if (await handleTreeRoutes(req, res, url, { timeline, loopback: isLoopback(req) })) {
    return
  }

  // ---- Baidu Netdisk login (settings) -----------------------------------
  // Loopback only: it writes the credential file and starts a device login.
  if (
    await handleNetdiskRoutes(req, res, url, {
      service: bdyService,
      core: bdyCore,
      configDir,
      loopback: isLoopback(req),
    })
  ) {
    return
  }

  // ---- remote agent control plane ---------------------------------------
  // The hub belongs to the bundled `remote` module; switching it off removes
  // the routes' backing and the endpoint answers 503 rather than pretending.
  if (
    await handleRemoteRoutes(req, res, url, {
      hub: () => feed.moduleApi<{ hub: RemoteAgentHub }>('remote')?.hub,
      hubToken: process.env.WAW_TUI_REMOTE_HUB_TOKEN ?? '',
      loopback: isLoopback(req),
    })
  ) {
    return
  }

  // ---- workflow panel ---------------------------------------------------
  // Templates and runs belong to the bundled `workflow` module. With it off the
  // routes answer 503, because disabling it has already cancelled the runs.
  if (
    await handleWorkflowRoutes(req, res, url, {
      api: () => feed.moduleApi<WorkflowModuleApi>('workflow'),
      currentSessionId: () => feed.currentSessionId?.() ?? undefined,
      enabled: () => feed.isModuleEnabled?.('workflow') !== false,
      loopback: isLoopback(req),
    })
  ) {
    return
  }

  // ---- plan panel -------------------------------------------------------
  // The plan module owns the rules and the emit; these routes are the desktop's
  // edit path, gated by the same module switch as the `cmd::plan::*` tools.
  if (
    await handlePlanRoutes(req, res, url, {
      api: () => feed.moduleApi<PlanService>('plan'),
      currentSessionId: () => feed.currentSessionId?.() ?? undefined,
    })
  ) {
    return
  }

  // ---- design tree pane -------------------------------------------------
  // Confirmation is the user's half of the mechanism; it goes through the same
  // service the model's tools use, gated by the same module switch.
  if (
    await handleDesignTreeRoutes(req, res, url, {
      api: () => feed.moduleApi<DesignService>('design-tree'),
      currentSessionId: () => feed.currentSessionId?.() ?? undefined,
    })
  ) {
    return
  }

  if (req.method === 'POST' && path === '/reconfigure') {
    const body = (await readJson(req)) as ConfigPatch
    const result = feed.reconfigure?.(body) ?? {
      applied: [],
      nextRun: [],
      saveError: 'unavailable',
    }
    sendJson(res, result.saveError ? 400 : 200, { ok: !result.saveError, ...result })
    return
  }

  sendJson(res, 404, { ok: false, message: `not found: ${path}` })
}

const server = createServer((req, res) => {
  void handle(req, res).catch((err) => {
    // A body over the limit is the client's fault, and it is the one error a
    // route cannot catch itself: `readJson` throws before the route body runs.
    if (err instanceof BodyTooLargeError) {
      sendJson(res, 413, { ok: false, message: err.message })
      return
    }
    sendJson(res, 500, {
      ok: false,
      message: err instanceof Error ? err.message : String(err),
    })
  })
})

/**
 * Restart the runs a host crash interrupted, when their plan is still live.
 *
 * `repairStaleRuns` is the only place that can tell a crash from a deliberate
 * stop: a header that still said `running` at boot belonged to a dead process,
 * while `interrupted` was written by a stop. So only the former is resumed, and
 * only with an ACTIVE plan behind it — a finished, paused or cleared plan is a
 * conversation that ended on purpose. A parked question is left to the client:
 * resuming it here would ask the same question twice.
 */
async function resumeInterruptedPlans(repaired: RepairedRun[]): Promise<void> {
  const feed = session.feed
  if (typeof feed.resume !== 'function') return
  for (const run of repaired) {
    if (run.status !== 'running') continue
    const plan = await readPlan(workspaceRoot, run.sessionId).catch(() => null)
    if (!plan || plan.status !== 'active') continue
    try {
      const outcome = await feed.resume(run.sessionId)
      if (outcome === 'started') {
        process.stderr.write(`[tui-host] resumed interrupted run for plan ${run.sessionId}\n`)
      }
    } catch (err) {
      process.stderr.write(
        `[tui-host] resume ${run.sessionId} skipped: ${err instanceof Error ? err.message : String(err)}\n`,
      )
    }
  }
}

void session.ready.then(async () => {
  try {
    const n = await syncMetaSessionsFromJsonl(configDir)
    process.stderr.write(`[tui-host] meta cache synced ${n} session(s) (bodies stay in JSONL)\n`)
  } catch (err) {
    process.stderr.write(
      `[tui-host] meta sync skipped: ${err instanceof Error ? err.message : String(err)}\n`,
    )
  }
  // The port is ours, so nothing in this process (or another host) is running:
  // every stored `running` header is a leftover from a dead process. Repair
  // BEFORE listening — a client that connects the moment the port opens would
  // otherwise read the stale header and draw a dead turn as Running, and the
  // repair would arrive after it had already built its transcript.
  // A plan and its todos are conversation state, but they used to live only
  // under the workspace root — a launch-time choice the installer replaced on
  // every update. The per-session snapshot in configDir is the durable copy;
  // a missing plan file is put back BEFORE the repair, because the resume below
  // decides on the plan it finds here.
  try {
    const restored = await restorePlanSnapshots(workspaceRoot, configDir)
    if (restored.length > 0) {
      process.stderr.write(`[tui-host] restored ${restored.length} plan snapshot(s)\n`)
    }
  } catch (err) {
    process.stderr.write(
      `[tui-host] plan snapshot restore skipped: ${err instanceof Error ? err.message : String(err)}\n`,
    )
  }
  // Same reasoning as the plan restore above: the tree is conversation state
  // whose authoritative copy sits under a launch-time root.
  try {
    const restored = await restoreDesignSnapshots(workspaceRoot, configDir)
    if (restored.length > 0) {
      process.stderr.write(`[tui-host] restored ${restored.length} design snapshot(s)\n`)
    }
  } catch (err) {
    process.stderr.write(
      `[tui-host] design snapshot restore skipped: ${err instanceof Error ? err.message : String(err)}\n`,
    )
  }
  let repaired: RepairedRun[] = []
  try {
    repaired = await repairStaleRuns(configDir)
    if (repaired.length > 0) {
      process.stderr.write(`[tui-host] marked ${repaired.length} stale run(s) interrupted\n`)
    }
  } catch (err) {
    process.stderr.write(
      `[tui-host] stale-run repair skipped: ${err instanceof Error ? err.message : String(err)}\n`,
    )
  }
  server.listen(PORT, HOST, () => {
    void hydrateBridgePassphrase(configDir)
    process.stderr.write(`[tui-host] listening http://${HOST}:${PORT}\n`)
    // A host started by the restart supervisor answers the tool call the old
    // process died inside BEFORE anything else touches that conversation. A
    // plan resume in the same session would start a second run; it is skipped
    // by `feed.resume` while the wake's run is live, and the wake runs first.
    void resumeRestartWake({
      configDir,
      port: PORT,
      instance: INSTANCE,
      pid: process.pid,
      wakeAfterRestart: (input) =>
        session.feed.wakeAfterRestart?.(input) ?? Promise.resolve('nothing'),
      describe: (intent, elapsedMs) =>
        buildRestartReport({
          intent,
          instance: INSTANCE,
          pid: process.pid,
          elapsedMs,
          pluginFiles: session.pluginFiles(),
          servers: session.feed.pluginServers?.() ?? [],
          toolCount: (session.feed.toolInventory?.() ?? []).filter((entry) => entry.kind === 'tool')
            .length,
        }),
    })
      .catch(() => false)
      .then(() => resumeInterruptedPlans(repaired))
  })
})

// The default `uncaughtException` guard now keeps the process alive, so a lost
// port race must exit explicitly — a second host that cannot listen is useless
// and would keep the desktop pointed at the wrong instance.
server.on('error', (err: NodeJS.ErrnoException) => {
  const line = err.code === 'EADDRINUSE' ? `port ${PORT} already in use` : err.message
  process.stderr.write(`[tui-host] server error: ${line}\n`)
  if (err.code === 'EADDRINUSE') process.exit(1)
})

/** How long a stop may spend flushing a turn to disk before we exit anyway. */
const EXIT_FLUSH_MS = 2_500

let shuttingDown = false

/**
 * Ordered stop: conversations first (their 400ms debounce must flush), then
 * the Go child, then the sockets. The old version only disposed the session,
 * so an adopted host left bdy-core and MCP children behind for the shell to
 * kill from the outside — which a process-group signal cannot always reach.
 */
function shutdown(reason: string, code = 0): void {
  if (shuttingDown) return
  shuttingDown = true
  process.stderr.write(`[tui-host] shutting down (${reason})\n`)
  const force = setTimeout(() => process.exit(code), EXIT_FLUSH_MS)
  force.unref()
  void (async () => {
    try {
      await session.dispose()
    } catch (err) {
      recordHostFault('dispose', err)
    }
    try {
      await bdyCore.stopAndWait()
    } catch {
      /* never started, or already gone */
    }
    nativeTools.close()
  })().finally(() => {
    // SSE responses are active connections: server.close() waits for them, so
    // end them or a quit with the window's event stream open would hang until
    // the shell's SIGKILL.
    for (const client of sseClients) {
      try {
        client.end()
      } catch {
        /* already gone */
      }
    }
    sseClients.clear()
    server.close(() => process.exit(code))
  })
}
process.on('SIGINT', () => shutdown('SIGINT'))
process.on('SIGTERM', () => shutdown('SIGTERM'))

/**
 * Record a fault in `host-errors.log` (the desktop surfaces the file, but a
 * user should not have to read it to notice a bad process).
 */
function recordHostFault(kind: string, err: unknown): void {
  const detail = err instanceof Error ? (err.stack ?? err.message) : String(err)
  process.stderr.write(`[tui-host] ${kind}: ${detail.split('\n')[0]}\n`)
  void appendFile(
    join(configDir, 'host-errors.log'),
    `${new Date().toISOString()} ${kind}: ${detail}\n`,
    'utf8',
  ).catch(() => undefined)
}

/**
 * An escaped exception leaves the process half-broken: a run's `finally` may
 * not have run, a lock or a partial write may be left behind, and the desktop
 * cannot tell "still working" from "wedged" because no terminal event can
 * arrive. The shell retries a dead host, so exit cleanly: a fresh process is
 * strictly better than one serving corrupted state. (Unhandled rejections are
 * only recorded — they routinely come from fire-and-forget probes.)
 */
function fatal(kind: string, err: unknown): void {
  recordHostFault(kind, err)
  shutdown(kind, 1)
  const hardStop = setTimeout(() => process.exit(1), EXIT_FLUSH_MS + 500)
  hardStop.unref()
}
process.on('uncaughtException', (err) => fatal('uncaughtException', err))
process.on('unhandledRejection', (reason) => recordHostFault('unhandledRejection', reason))
