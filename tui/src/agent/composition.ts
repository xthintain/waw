// agent/composition.ts — wire registry + tools + llm + surface + executor into a runnable kernel.
import { join } from 'node:path'
import type { NoticeContext } from './notice.js'
import { DEFAULT_TASKS, type AppConfig } from '../config/index.js'
import { TaskRegistry } from './task-registry.js'
import { resolveLlm } from './llm.js'
import type { LlmProvider } from './llm.js'
import { ToolRegistry } from './tool-registry.js'
import { RunToolSurface, type ToolDisclosure } from './tool-surface.js'
import { ToolExecutor, type RemoteLineCounter } from './tool-executor.js'
import { createDesktopToolPorts } from './desktop-ports/create.js'
import type {
  BdyNetdiskPort,
  HostRestartPort,
  NativeShellJobPort,
  NativeToolPort,
  TreePort,
} from './desktop-ports/types.js'
import { registerDesktopBuiltinTools } from './tools/desktop/register.js'
import { isOnDemandDesktopTool } from './tools/desktop/on-demand-policy.js'
import { TREE_TOOL_NAMES } from './tools/desktop/tree.js'
import { buildSystemPrompt } from './system-prompt.js'
import { parallelPromptSection } from '../feed/parallel/prompt.js'
import { resolveShellTarget } from './shell-target.js'
import { collectAgentsMd } from './agents-md.js'
import { formatSkillPromptSection } from '../plugin-hub/skill-book/index.js'
import { boundRootFor, getRemoteWorkspace } from './session-workspace.js'
import { cachedGitInfo } from './git-info.js'
import { remoteCapabilitiesFor } from './remote/capabilities.js'
import { remoteFlavorOf } from './remote/flavor.js'
import { COMPOSED_REMOTE_TOOLS, remoteToolRouting } from './remote/routing.js'
import { runAgent, defaultItemChain } from './runner.js'
import { createWorkspaceChanges } from './workspace-changes/index.js'
import { SUBAGENT_MAX_ROUNDS, SUBAGENT_SYSTEM_NOTE } from './subagent-limits.js'
import { createAgentPipelines, type AgentPipelines } from './pipelines.js'
import { PluginStore } from '../plugin-hub/store.js'
import { PluginHub } from '../plugin-hub/hub.js'
import { McpConnection } from '../plugin-hub/mcp-client.js'
import { buildTransport } from '../plugin-hub/transports.js'
import { sdkTransports } from '../plugin-hub/sdk-transports.js'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import type { PluginServer, ServerStatus } from '../plugin-hub/types.js'
import type {
  CompactionArchiveSaver,
  OpenAiTool,
  RunParams,
  StreamBlock,
  ToolHandler,
} from './types.js'
import type { FileEditLedger } from './file-edit-ledger.js'
import type { LlmMessage } from '@waw/llm-compat'
import type { AgentEvent } from '../feed/events.js'
import { ModuleRegistry } from '../core/registry.js'
import { createConnectors } from '../core/connectors.js'
import type { Connectors } from '../core/connectors.js'
import { compactToTarget, estimateTokens, tokenCount } from './context.js'
import { compressContextExtractively, type ContextSummaryPort } from './context-summary.js'
import { normalizeAssistantMarkdown } from '../lib/normalize-markdown.js'
import type { Chain } from '../core/chain.js'
import type { ToolGate } from './tool-surface.js'
import { PluginModuleBridge, type AnyChain, type StageRefusal } from '../plugin/module-bridge.js'
import type { LlmStreamItem } from '@waw/llm-compat'
import { randomUUID } from 'node:crypto'
import { runBundledPlugins } from '../plugins/runner.js'
import type { BundledRuntime } from '../plugins/runner.js'

/** Exact name or a trailing-`*` prefix pattern. */
export function matchesToolPattern(name: string, patterns: readonly string[]): boolean {
  return patterns.some((pattern) =>
    pattern.endsWith('*') ? name.startsWith(pattern.slice(0, -1)) : name === pattern,
  )
}
import { BUNDLED_PLUGINS } from '../plugins/index.js'
import type { BundledNested, BundledPresent } from '../plugin/bundled.js'

export interface KernelComposition {
  registry: ToolRegistry
  surface: RunToolSurface
  executor: ToolExecutor
  /** The plugin ecosystem. Its own module — the built-ins only reach in through `tool::*`. */
  plugins: PluginHub
  /**
   * The module system: what the program is made of, and the named pipelines a
   * plugin may place a stage in.
   *
   * Owned here because this is where the chains are BUILT — `itemToBlock` is
   * handed to the runner below, so the composition is the only thing that can
   * honestly hand out a handle to it.
   */
  modules: ModuleRegistry
  moduleBridge: PluginModuleBridge
  /**
   * The eleven typed seams, held here so the host can reach the ones the runner
   * does not own — a scheduler wake is `wakeInject`, a memory plugin writes on
   * `turnEnd`. `chains()` is the same set, untyped, for the plugin bridge.
   */
  pipelines: AgentPipelines
  /** The named pipelines, for the bridge to resolve a plugin's request against. */
  chains(): Record<string, AnyChain | undefined>
  /**
   * Prompt sections contributed by plugins, merged into every prompt build.
   *
   * A live MAP rather than a setter function: a section added while a run is in
   * flight must reach the next run, and a plugin removing one on unload must not
   * need the pipeline to be rebuilt. The composition reads it per run.
   */
  pluginPromptSections: Map<string, string>
  /**
   * The capability surface, so the feed can reach an optional module the same way
   * the runner does — through a connector that honours the switch.
   */
  connectors: Connectors<LlmMessage>
  /**
   * Which built-in tools a module switch removes. Shared with the feed so the
   * advertise path and the `/tools` inventory cannot disagree about whether a
   * tool is available — they did, and the panel was the one telling the truth.
   */
  toolGate: ToolGate
  /**
   * The mechanisms that ship with the program, loaded through the plugin
   * contract rather than wired in by this file.
   *
   * Held so the host can (a) hand them the run slot they cannot have yet at
   * construction time and (b) unload them with everything they installed. A
   * mechanism's own capability is reached through `modules.get(id)` — this is
   * the lifecycle handle, not the capability.
   */
  bundled: BundledRuntime
  /**
   * Shell jobs that outlived their tool call (desktop mode only).
   *
   * Held by the composition because the host must be able to kill them on
   * shutdown: they run in their own process group, so nothing else would take
   * them down and a closed window would leave builds running forever.
   */
  tasks: TaskRegistry | null
  toolsOpenAi(): OpenAiTool[]
  /**
   * The tools one conversation may call, with the ones a remote binding cannot
   * serve removed. The schema a request advertises and the router that executes
   * it must agree, or the model is offered a tool that fails on use.
   */
  toolsFor(sessionId?: string): OpenAiTool[]
  /**
   * Tokens a request carries besides the transcript for one conversation: the
   * system prompt (skills index included) and the advertised tool schemas.
   * The feed adds this to the history it reports, so the meter and the
   * compaction guards see the same number the wire does.
   */
  contextOverheadTokens(sessionId?: string): number
  /**
   * The same overhead, split: what the instructions cost and what the
   * advertised tool schemas cost. Kept in one place so the meter's breakdown
   * and its total can never disagree.
   */
  contextOverheadParts(sessionId?: string): { promptTokens: number; toolTokens: number }
  run(
    runParams: Omit<RunParams, 'workspaceRoot' | 'systemPrompt' | 'tools'>,
  ): AsyncIterable<AgentEvent>
}

/**
 * Build the plugin hub from a config.
 *
 * Declared servers come from config.json AND the store, config winning on an id
 * clash (an explicit declaration should beat a remembered import). Nothing is
 * started here: the hub is lazy, so booting the CLI never spawns a child process
 * for a plugin the session may not use.
 *
 * `onStatus` is the lifecycle's only route to the screen. The hub does not watch
 * its servers and the UI does not watch the hub — the hub reports, and this is
 * where that report is handed to whoever renders it. Omitting it (an older
 * caller) simply means nothing is rendered, which is why the production path
 * must pass one: without it a plugin that fails to start is indistinguishable
 * from one that was never declared.
 */
export function createPluginHub(
  config: AppConfig,
  onStatus?: (status: ServerStatus) => void,
): PluginHub {
  // A partial config (a hand-built one, an older caller) means "no plugins",
  // never a crash: the ecosystem is optional to every session that does not use
  // it, and booting must not depend on it being configured.
  const cfg = config.plugins
  if (!cfg) return new PluginHub({ servers: [], connect: unreachableConnect, onStatus })
  const store = new PluginStore(cfg.storePath)
  const byId = new Map<string, PluginServer>()
  for (const s of store.list()) byId.set(s.id, s)
  // Config wins on an id clash, so a server the user wrote into config.json is
  // never shadowed by a remembered import of the same id.
  for (const s of cfg.servers ?? []) byId.set(s.id, s)
  const autoLoad = cfg.autoLoad ?? []
  const servers = [...byId.values()].map((s) =>
    autoLoad.includes(s.id) ? { ...s, autoLoad: true } : s,
  )

  // Config-declared servers are excluded from the file: plugins.json records what
  // the PROGRAM learned, and rewriting the user's config declarations into it
  // would leave two sources of truth for the same server.
  const configIds = new Set((cfg.servers ?? []).map((s) => s.id))
  const persist = (list: PluginServer[]) => {
    const next = list.filter((s) => !configIds.has(s.id))
    // Remove from the store whatever is no longer declared, then upsert the rest
    // — a removal has to actually delete the entry, not merely stop mentioning it.
    for (const existing of store.list()) {
      if (!next.some((s) => s.id === existing.id)) store.remove(existing.id)
    }
    for (const s of next) store.upsert(s)
  }

  return new PluginHub({
    servers,
    onStatus,
    onChange: persist,
    // The user's off-decisions, from the store. Handed in rather than left to be
    // read off the declarations, because the declarations of exactly the servers
    // that need it are the ones that do NOT survive (see `PluginStore`).
    disabled: store.disabledIds(),
    connect: (server) =>
      new McpConnection(server, {
        client: new Client({ name: 'waw', version: '1.0.0' }),
        transport: buildTransport(server, sdkTransports),
      }),
  })
}

/** With no servers declared this is never called; it exists to satisfy the type. */
function unreachableConnect(server: PluginServer): McpConnection {
  return new McpConnection(server, { client: {} as Client, transport: {} as never })
}

/**
 * The settings a live session may change between runs.
 *
 * Read at the start of every run rather than baked in at composition time: rebuilding
 * the composition to change a provider would recreate the plugin hub, killing every
 * plugin child process the session had started.
 */
export interface RuntimeConfig {
  /** The provider the next run uses. Replaced by /config when the model changes. */
  llm: LlmProvider
  /**
   * The provider a NESTED turn uses (subagent, workflow Agent node).
   *
   * A nested turn has no run of its own to carry an effort tier, so it resolved
   * `llm` above — whose live effort is the PROCESS default, not the
   * conversation's. Every workflow node therefore ran at `off` even when the
   * session was set to `high`. The owner resolves it per conversation instead.
   */
  llmForSession?: (sessionId?: string) => LlmProvider
  /** Context budget in tokens. */
  contextTokens: number
  /** Compact automatically when the context crosses the threshold. */
  autoCompact: boolean
  /** The fraction of the budget that triggers compaction. */
  compactThreshold: number
  /** `summary` uses the background model summary; `extractive` keeps the legacy trim. */
  compactionMode?: 'summary' | 'extractive'
  /** A completed background summary the runner may consume. */
  contextSummary?: ContextSummaryPort
  /** Fraction of the window that forces a synchronous pass (default 0.9). */
  hardLimitThreshold?: number
  /** Provider-calibrated multiplier shared with the feed's context meter. */
  contextCalibration?: number
  /** True when the history entering this run is already summarized. */
  contextCompressed?: boolean
  /** Persist pre-compaction folded messages and return an archive ID readable via tool. */
  saveCompactionArchive?: CompactionArchiveSaver
  /**
   * Called when `session::set_title` renames the conversation.
   *
   * The tool port itself is process-local (one title in memory); persistence and
   * the sidebar event belong to whoever owns the session store, so the feed
   * injects this rather than the port reaching for a path it does not own.
   */
  onSessionTitle?: (title: string) => void
  /**
   * Sink for events a BUILT-IN tool publishes on the live feed.
   *
   * Plugins have `host.emit`; a built-in tool has no host, so the owner of the
   * feed injects this instead of the tool reaching for a transport it does not
   * own. The report pane (`ui::report`) is the only user so far.
   */
  onEvent?: (event: AgentEvent, sessionId?: string) => void
  /**
   * The conversation's file ledger. A parallel child needs its own (its run
   * writes are not the parent's), so the owner passes it per run.
   */
  fileEdits?: FileEditLedger
  /** Endpoint facts stamped on structured notices for a run. */
  noticeContext?: NoticeContext
}

export type CompositionMode = 'cli' | 'desktop'

export function createComposition(
  config: AppConfig,
  opts: {
    /**
     * `cli` — slim 8-tool Ink surface (default).
     * `desktop` — full desktop-native tool surface for agent-desktop / http-host.
     */
    mode?: CompositionMode
    /** Live reasoning effort (runtime-switchable from the TUI). */
    reasoningEffort?: () => AppConfig['llm']['reasoningEffort']
    /**
     * A ready-made provider, used instead of resolving one from `config`.
     *
     * Tests inject a deterministic double here; production leaves it out so the
     * provider (and therefore the API key in force) is read from the config.
     * A caller that also hands over a `runtime` wins: `runtime.llm` is what the
     * kernel runs on, this is only the fallback.
     */
    llm?: LlmProvider
    /** A prebuilt plugin hub (tests inject one with stubbed connections). */
    plugins?: PluginHub
    /**
     * Where a plugin's lifecycle report goes. The hub never renders and the UI
     * never watches, so this is the seam between them; production passes a
     * function that emits a `pluginStatus` event on the feed.
     */
    onPluginStatus?: (status: ServerStatus) => void
    /** See RuntimeConfig: read per run, so a change lands on the next one. */
    runtime?: RuntimeConfig
    /**
     * The llm → ui pipeline, if the caller wants to build it.
     *
     * Injectable so a test can hand in a chain it holds and assert on what a
     * stage did; production lets the composition build the default.
     */
    itemToBlock?: Chain<LlmStreamItem, StreamBlock | null>
    /**
     * Where a refused stage insert goes. A plugin that asked for a pipeline this
     * build does not have should be visible rather than silently absent, and the
     * composition has no screen — so it reports and the feed renders.
     */
    onModuleRefusal?: (refusal: StageRefusal) => void
    /**
     * How to persist a session, when the caller has somewhere to put it.
     *
     * Injected because the session FILE lives beside the feed's config dir, not
     * here — and a composition that pretended to own it would either need the
     * path or leave the capability unimplemented. Omitting it is legitimate (a
     * test, a session with no store); the connector then reports that it did not
     * save rather than failing silently.
     */
    sessionSink?: (...args: unknown[]) => unknown
    /**
     * The module registry, already built by `core/bootstrap`.
     *
     * Injected rather than constructed here, and that is the whole design: the
     * manager is a PLUGIN, so building the registry needs to load a file — which
     * is async, and belongs at the app's boot where the other async work is.
     * This function stays synchronous and pure, and a caller that has no module
     * system passes nothing and gets the built-ins.
     *
     * The registry is held by REFERENCE and filled later (`adoptModules` on the
     * feed), which is what lets the manager's set become the program's without
     * rebuilding the kernel — and rebuilding would recreate the plugin hub and
     * orphan every child process the session had started.
     */
    modules?: ModuleRegistry
    /**
     * The gallery surface, when the shell hosting this kernel has one.
     *
     * The `present` mechanism owns the `ui::present` tool; this is the one thing
     * it cannot build. Without it the tool still exists in desktop mode and says
     * the surface is unavailable — the mechanism stays honest, and installing a
     * surface later needs no change here or in the plugin.
     */
    present?: BundledPresent
    /**
     * The host's bdy-core view, for the `bdy::*` tools.
     *
     * Injected rather than built here: the kernel may not import `host/`, and the
     * child's lifetime belongs to the host that also shuts it down. A host that
     * passes nothing still gets the tools — they answer that they are unwired.
     */
    bdy?: BdyNetdiskPort
    /** The Rust tool runtime, when the host owns a waw-tools child. */
    nativeTools?: NativeToolPort
    /** Native shell jobs for the foreground budget. */
    nativeShell?: NativeShellJobPort
    /** The host's engineering-tree view, for `cmd::tree::*`. */
    tree?: TreePort
    /** The host's self-restart control, for `host::restart`. */
    hostRestart?: HostRestartPort
    /** Archive lookup from the host's meta cache (see `DesktopToolPorts`). */
    archivedSessions?: () => Set<string>
  } = {},
): KernelComposition {
  const registry = new ToolRegistry()
  const plugins = opts.plugins ?? createPluginHub(config, opts.onPluginStatus)

  // The module system. Built before the tools so that the pipelines it hands out
  // exist before anything can ask to insert into them — a plugin loaded at boot
  // must find a chain, not a promise of one.
  //
  // The registry comes from the caller when it has one (a booted program) and is
  // built empty when it does not (a test). Empty rather than pre-filled: this
  // function must not decide the module set, or the manager could not change it.
  const modules = opts.modules ?? new ModuleRegistry()
  /**
   * Prompt sections plugins contribute, keyed by section id.
   *
   * Declared up here because the prompt assembly closure below reads it, and the
   * plugin API writes to it long after this function returned — one map, two
   * directions, no rebuild in between.
   */
  const pluginPromptSections = new Map<string, string>()
  // The one pipeline there is so far. More arrive as more of the agent is
  // wrapped; each is a named entry here and nothing else changes.
  const itemToBlock = opts.itemToBlock ?? defaultItemChain()
  /**
   * Markdown normalization does NOT belong in this chain, and it took a real bug to
   * settle that. It sat here as an `itemToBlock` stage — installed unconditionally,
   * reading the registry inside the stage so the `/modules` switch stayed live.
   *
   * Both of those choices were right. The GRANULARITY was wrong. The items flowing
   * through this chain are DELTAS, and `normalizeAssistantMarkdown` is a whole-DOCUMENT
   * transform: `fixInlineMarkdownLayout` merges and splits lines against one another
   * and the result is `trimEnd()`-ed. Run per delta, it treats every fragment as a
   * complete answer and eats the newlines sitting on fragment boundaries —
   * `"\n- 第一"` → `"- 第一"`, `"项内容\n"` → `"项内容"`. Measured against a live
   * endpoint, the same answer came out 10 lines raw, 4 lines through this stage, and
   * 10 lines when normalized once at the end.
   *
   * So the stage is gone and the transform moved to the viewport, where the text is
   * whole: `stream/body-text.ts` is now the single entry point, and `Stream.tsx` calls
   * it from BOTH the row budget and the renderer — which is the agreement this comment
   * says must not be made conditional. That agreement is kept by one shared function
   * rather than by one shared pipeline stage, and the switch is kept live by pushing
   * the markdown CONNECTOR into that function (`app.tsx`, after `adoptModules`).
   */
  const llm = opts.llm ?? resolveLlm(config, opts.reasoningEffort)

  /**
   * The connectors — the surface every consumer of an optional capability goes
   * through, so a switch flipped in `/modules` is honoured where the capability
   * is USED rather than only where it is displayed.
   *
   * Built once but read per call: each connector asks the registry at the moment
   * it is consulted, which is what `autoCompact` (a boolean frozen at boot) could
   * not do.
   *
   * Built BEFORE the surface and the executor, because they take the extern
   * connector where they used to take the hub — see below.
   */
  const connectors = createConnectors<LlmMessage>({
    registry: modules,
    compaction: {
      compact: (m, cap, threshold) => compactToTarget(m, cap, threshold),
      extract: (m, cap, threshold, opts) =>
        compressContextExtractively(m, {
          thresholdTokens: threshold ?? Math.floor(cap * 0.85),
          contextLimitTokens: cap,
          modelSummary: opts?.modelSummary,
          hardLimit: opts?.hardLimit,
          ...(opts?.onFolded
            ? {
                onFolded: (older, summaryBody) => opts.onFolded?.(older, summaryBody),
              }
            : {}),
        }),
      count: (m) => tokenCount(m),
    },
    markdown: (text) => normalizeAssistantMarkdown(text),
    extern: plugins,
    // The session file lives where the FEED can see it (the config dir), not
    // here, so the implementation is injected. Passing nothing would leave the
    // connector with no implementation and it would refuse every save — which is
    // a real bug this had: `enabled()` said true while `save()` refused, so the
    // two disagreed about the same module.
    ...(opts.sessionSink ? { session: opts.sessionSink } : {}),
  })

  // The surface reads BOTH catalogues: built-ins from the registry, external
  // tools from the hub (only the ones `tool::load` has admitted). It is handed
  // the extern CONNECTOR rather than the hub — the connector already has the
  // `ExternSurface` shape, and going through it is what makes the extern switch
  // live. Handing over the hub directly would mean `tool::search` still found
  // tools with the module off, which is the switch not working.
  //
  // The GATE is the same idea for built-ins: a tool whose module is off is not
  // advertised, so the model never sees it and never spends a turn calling
  // something that would refuse. A tool that exists but always refuses is worse
  // than an absent one — the model keeps reaching for it.
  // Which built-in tools a module switch can remove. One place, because the
  // ADVERTISE path and the `/tools` INVENTORY must agree: a tool hidden from the
  // model but still listed as loaded is the exact bug this replaced (the panel
  // said `shell off` while `/tools` read 7 of 7).
  //
  // Asked per tool, per call, against the LIVE registry — which is why this reads
  // `connectors` rather than a snapshot. The manager's set reaches here by `adopt`
  // into the same registry object the composition already holds.
  //
  // The rule is DECLARATIVE: a module says which tools it owns, and a tool is
  // offered unless its owner is switched off. `shell::exec` used to be the one
  // hard-coded name here; that made the kernel the only party able to gate a
  // tool, so a plugin-declared module could never do it. An unowned tool is
  // offered — absence is not a decision.
  const toolGate: ToolGate = {
    offers: (name) => {
      const owner = modules.ownerOfTool(name)
      return owner === undefined || modules.isEnabled(owner)
    },
  }

  // Extension packs (spec / workflow / memory / netdisk / sandbox / …) leave
  // tools[] and wait for tool::search + tool::load. That is a CONTEXT BUDGET, and
  // both hosts pay it: the CLI used to advertise nothing on demand only because
  // it registered almost nothing. Now that it carries the same pack, hiding the
  // packs behind one discovery round is what keeps the per-request schema cost
  // where it was instead of multiplying it by six.
  const mode: CompositionMode = opts.mode ?? 'cli'
  const disclosure: ToolDisclosure = { isOnDemand: isOnDemandDesktopTool }
  const surface = new RunToolSurface(registry, connectors.extern, toolGate, disclosure)
  // The user's tool blacklist applies wherever a tool can be called. Passing it
  // in desktop mode only was a real defect: a CLI user's `permissions.toolBlacklist`
  // was read, displayed by `/config`, and never consulted.
  const executor = new ToolExecutor(
    registry,
    surface,
    connectors.extern,
    () => config.toolBlacklist,
  )

  /**
   * How the edit ledger measures a file the run wrote on a remote host.
   *
   * Resolved per call, because the transport is per conversation. An older
   * plugin has no `lineCount` and a local conversation has no remote workspace:
   * both return null, and the ledger keeps recording those edits as unknown
   * instead of claiming zero lines changed.
   */
  const remoteLineCounter: RemoteLineCounter = async (sessionId, path, signal) => {
    const port = remoteToolRouting.workspacePort(sessionId)
    if (!port?.lineCount) return null
    return port.lineCount(path, { signal })
  }
  executor.setRemoteLineCounter(remoteLineCounter)

  /**
   * The single remote router for workspace-scoped tools.
   *
   * Installed in the kernel, not in a desktop plugin: the plugin used to hold a
   * hardcoded name set, so a tool added to the kernel silently ran HERE with the
   * remote path as cwd. The declaration (`scope`) and the adapter table decide
   * now; the plugin supplies only the transport.
   */
  executor.toolCall.insert({
    id: 'remote-routing',
    stage: async (call, next) => {
      if (!getRemoteWorkspace(call.ctx.sessionId)) return next(call)
      const definition = call.definition
      if (definition?.scope !== 'workspace') return next(call)
      // shell::exec must keep the shell policy/HITL, cmd::task delegates to it,
      // and spec tools do their own file IO; all declare `remoteHandler`.
      if (definition.remoteHandler || COMPOSED_REMOTE_TOOLS.has(definition.name)) return next(call)
      return remoteToolRouting.call(definition.name, call.args, call.ctx)
    },
  })

  /**
   * May this tool be offered in THIS conversation?
   *
   * A workspace tool with no remote implementation is not advertised in a
   * remote-bound session: a tool that only ever refuses costs a turn and makes
   * the model retry. The router refuses it as well, which covers a history that
   * predates the binding.
   */
  const remotelyAvailable = (name: string, sessionId?: string): boolean => {
    if (!getRemoteWorkspace(sessionId)) return true
    const definition = registry.get(name)?.definition
    if (definition?.scope !== 'workspace') return true
    if (definition.remoteHandler || COMPOSED_REMOTE_TOOLS.has(name)) {
      return remoteToolRouting.current() !== null
    }
    return remoteToolRouting.supports(name)
  }

  /**
   * Assemble a prompt from its base and the sections that may contribute.
   *
   * A SECTION is included when its owner is on. That is the same rule the tool
   * gate uses one level up, and it is what lets a plugin add a prompt section by
   * declaring it: the kernel never learns the section's name, and `prompt` off
   * drops exactly the section that module owns (the AGENTS.md block) rather than
   * the whole assembly — a plugin's section does not become collateral damage of
   * a switch on a different module.
   */
  const assemblePrompt = (base: string, sections: Record<string, string>): string => {
    let out = base
    for (const [id, text] of Object.entries(sections)) {
      const body = text.trim()
      if (!body) continue
      const owner = modules.ownerOfPromptSection(id)
      if (owner !== undefined && !modules.isEnabled(owner)) continue
      out = `${out}\n\n${body}`
    }
    return out
  }

  /**
   * The eleven named pipelines a plugin may insert into.
   *
   * BUILT DOWN HERE, AFTER the executor, and that is not tidiness: `toolCall` is
   * the executor's own chain (`executor.toolCall`), so a bag assembled above it
   * could not name it. The two things that consume this bag — the module bridge
   * and the run loop — both take it as a FUNCTION (`chains()`), called long after
   * this line, so their being written earlier would not have worked either; the
   * bag has to be honest about what exists at the moment someone asks.
   *
   * Every chain's terminal is the behaviour that was hard-coded before the seam,
   * so with nothing inserted this is the old code path rather than a parallel
   * implementation of it.
   */
  const pipelines: AgentPipelines = createAgentPipelines({
    itemToBlock,
    toolCall: executor.toolCall,
    assemblePrompt,
  })

  const chains = (): Record<string, AnyChain | undefined> => ({ ...pipelines })
  const moduleBridge = new PluginModuleBridge({
    registry: modules,
    chains,
    ...(opts.onModuleRefusal ? { onRefusal: opts.onModuleRefusal } : {}),
  })

  /**
   * Isolated nested run for cmd::subagent.
   *
   * Web reuse is `AgentRunner` in a fresh process-like context. Here the kernel
   * is in-process, so isolation means a fresh history + a fresh ToolExecutor
   * (its own edit ledger) + a surface that cannot recurse into cmd::subagent or
   * block on a human. The tool registry is shared on purpose: that is what makes
   * the subagent able to use the same built-ins.
   */
  const subagentPort: { run: BundledNested } = {
    async run(input, signal) {
      const requested = input.modelId?.trim()
      if (requested && requested !== config.llm.model) {
        return {
          ok: false,
          error: `desktop only runs its active model (${config.llm.model}); requested ${requested}`,
        }
      }
      const workspaceRoot = boundRootFor(input.sessionId, config.workspaceRoot)
      const nested = new RunToolSurface(registry, connectors.extern, toolGate, disclosure)
      // A child sees the packs the parent already loaded — re-searching them
      // inside a subagent would burn rounds for a decision already made.
      nested.advertise(surface.admittedNames())
      for (const name of [
        'cmd::subagent',
        'cmd::scheduler',
        'session::set_title',
        'misc::ask_human',
        'ui::present',
        'workspace::switch',
      ]) {
        nested.disable(name)
      }
      if (input.denyTools && input.denyTools.length > 0) {
        for (const def of registry.list()) {
          if (matchesToolPattern(def.name, input.denyTools)) nested.disable(def.name)
        }
      }
      // Tools granted to THIS child alone (a workflow node's dispatch tool). They
      // live on the child's own surface + executor, so the conversation and any
      // concurrent run never see them, and they vanish with the child.
      const localHandlers = new Map<string, ToolHandler>()
      for (const tool of input.extraTools ?? []) {
        if (input.denyTools && matchesToolPattern(tool.definition.name, input.denyTools)) continue
        nested.addLocal(tool.definition)
        localHandlers.set(tool.definition.name, (args, ctx) =>
          tool.handler(args, {
            signal: ctx.signal,
            ...(ctx.sessionId ? { sessionId: ctx.sessionId } : {}),
          }),
        )
      }
      const nestedExecutor = new ToolExecutor(
        registry,
        nested,
        connectors.extern,
        () => config.toolBlacklist,
      )
      // The nested run gets its own tail (isolated ledger) but must keep the
      // stages plugins put on the tool call — above all the remote agent's
      // routing, without which a subagent of a remote conversation ran its
      // shell/fs tools LOCALLY with the remote path as cwd.
      nestedExecutor.inheritStagesFrom(executor)
      // A subagent in the same remote conversation writes on the same host;
      // its ledger must be able to measure those files too.
      nestedExecutor.setRemoteLineCounter(remoteLineCounter)
      if (localHandlers.size > 0) nestedExecutor.setLocalTools(localHandlers)
      const basePrompt = buildSystemPrompt({
        workspaceRoot,
        shell: resolveShellTarget(),
        outputStyle: config.outputStyle,
      })
      // Every child gets the note: the parent's own prompt may still tell it to
      // ask a human, and the cap contract is invisible until the tools vanish.
      const systemPrompt = input.system?.trim()
        ? `${basePrompt}\n\n${input.system.trim()}\n\n${SUBAGENT_SYSTEM_NOTE}`
        : `${basePrompt}\n\n${SUBAGENT_SYSTEM_NOTE}`
      let text = ''
      let toolCalls = 0
      // Mechanism notes the child produced (max rounds, empty answer, stream
      // cut). They explain an empty final text; without them the caller only
      // saw "(empty response)" and could do nothing but retry blindly.
      const notes: string[] = []
      try {
        for await (const ev of runAgent(
          {
            prompt: input.prompt,
            // The PARENT conversation's id when the caller supplied one: the
            // toolCall stages (remote routing) look the workspace up by
            // sessionId, so a synthetic id made a remote subagent unresolvable.
            // Events are consumed here, not emitted into that conversation.
            sessionId: input.sessionId ?? `subagent-${randomUUID()}`,
            ...(input.origin ? { origin: input.origin } : {}),
            signal,
            messages: [],
            tools: () => nested.toOpenAiTools(),
            workspaceRoot,
            systemPrompt,
            // The platform limit, not a per-call guess. `input.maxRounds` is an
            // internal override (tests, embedding); the tool no longer offers it.
            maxRounds:
              typeof input.maxRounds === 'number' && input.maxRounds > 0
                ? Math.floor(input.maxRounds)
                : SUBAGENT_MAX_ROUNDS,
            // No human is attached to a subagent: approvals resolve to "deny"
            // rather than leaving the nested run blocked forever.
            onHtl: async () => 'no',
          },
          {
            llm: opts.runtime?.llmForSession?.(input.sessionId) ?? opts.runtime?.llm ?? llm,
            executor: nestedExecutor,
            workspaceRoot,
            systemPrompt,
            contextTokens: opts.runtime?.contextTokens ?? config.llm.contextTokens,
            autoCompact: false,
            compaction: connectors.compaction,
            compactionMode: 'extractive',
            surface: nested,
            itemToBlock,
            noticeContext: {
              ...(config.llm.baseUrl ? { url: config.llm.baseUrl } : {}),
              model: config.llm.model,
            },
          },
        )) {
          if (ev.type !== 'block') continue
          if (ev.block.kind === 'text') text += ev.block.text
          else if (ev.block.kind === 'tool') toolCalls += 1
          else if (ev.block.kind === 'meta' && ev.block.text) notes.push(ev.block.text)
        }
        const trimmed = text.trim()
        if (trimmed) return { ok: true, text: trimmed, toolCalls }
        const why = notes.length > 0 ? `; ${notes.join(' | ')}` : ''
        return {
          ok: true,
          text: `(empty response: ${toolCalls} tool call(s)${why})`,
          empty: true,
          toolCalls,
        }
      } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : String(err) }
      }
    },
  }

  /**
   * The program's own mechanisms, loaded through the SAME plugin contract a file
   * plugin uses — so each one declares a module (visible in `/modules`, switchable
   * by the user), owns its tools, and is taken back when unloaded.
   *
   * Loaded HERE — after the isolation primitive above, before the built-in tool
   * surface below. The ordering is load-bearing twice: the desktop registrar
   * asserts that every name in `DESKTOP_TOOL_NAMES` exists, and `cmd::scheduler` /
   * `cmd::subagent` are now registered by their mechanisms rather than by that
   * file; and it runs before any run can start, which is what lets a mechanism's
   * tool be in the catalogue the first prompt is built from.
   *
   * `nested` is ready at this point because isolation is assembled from the kernel
   * surface. The run slot (`wake`) is not: the feed that owns conversations is
   * built after this returns, so the host refuses a wake-up with a reason until
   * the feed installs it, rather than dropping it silently.
   */
  /**
   * Background tasks, where the program can honour them.
   *
   * The desktop host keeps conversations alive across a detached build; the CLI
   * is one process per invocation with nowhere to report back to, so it keeps
   * the old "the timeout kills" behaviour rather than claiming otherwise.
   * `ready()` reads the previous run's records and marks anything still
   * `running` as lost — a task whose process died with the old host must not
   * look alive in the panel.
   */
  const tasks =
    mode === 'desktop'
      ? new TaskRegistry({
          dir: join(config.configDir, 'tasks'),
          // A hand-built config in a test may predate `tasks`; the defaults are
          // the same ones loadConfig would have filled in.
          maxRuntimeMs: (config.tasks ?? DEFAULT_TASKS).maxMs,
        })
      : null
  void tasks?.ready()

  const bundled = runBundledPlugins({
    plugins: BUNDLED_PLUGINS,
    registry,
    moduleBridge,
    promptSections: pluginPromptSections,
    llm: () => ({ model: config.llm.model, wireFormat: config.llm.wireFormat }),
    hub: plugins,
    paths: {
      workspaceRoot: config.workspaceRoot,
      configDir: config.configDir,
      skillsDir: config.skillsDir,
    },
    nested: (input, signal) => subagentPort.run(input, signal),
    // A mechanism that calls a tool does it the way the model does — through the
    // SAME executor, so the tool-call chain, the user's blacklist and the edit
    // ledger all apply. Reaching into the registry's handler would be a back door
    // the model never had. A call made outside any run gets a signal that never
    // aborts; the mechanism's own cancellation is in `opts.signal`.
    callTool: (name, args, callOpts) =>
      executor.call(name, args, {
        requestId: callOpts?.requestId ?? 'workflow',
        signal: callOpts?.signal ?? new AbortController().signal,
        workspaceRoot: boundRootFor(callOpts?.sessionId, config.workspaceRoot),
        ...(callOpts?.sessionId ? { sessionId: callOpts.sessionId } : {}),
        ...(callOpts?.origin ? { origin: callOpts.origin } : {}),
        ...(callOpts?.bypassShellBlacklist ? { bypassShellBlacklist: true } : {}),
      }),
    // The runtime-level sink is the fallback for a call made outside a run; a
    // run's own sink reaches the tool through ToolContext instead, so concurrent
    // conversations rename themselves rather than whatever the UI is showing.
    session: { setTitle: (title) => opts.runtime?.onSessionTitle?.(title) },
    mode,
    ...(tasks ? { tasks } : {}),
    // A gallery belongs to the shell that can draw one. Desktop has the tool but
    // no surface yet, so the mechanism refuses honestly; a shell that installs
    // `present` gets the same tool with real behaviour and no plugin change.
    ...(opts.present ? { present: opts.present } : {}),
  })

  // ONE pack, two hosts. What a host lacks is a SURFACE, not a capability, so the
  // surface is declared by which port exists: `report` / `suggest` are the two
  // tools that only make sense where a client can draw them. Everything else —
  // fs, shell, code, web, session, plugin, skill, sandbox/bdy, workflow, spec,
  // memory, plan, goal, subagent — is registered identically in both, and offering
  // it is still decided per tool by the GATE at advertise time.
  const ports = createDesktopToolPorts({
    config,
    plugins,
    shellPolicy: config.shellPolicy,
    ...(opts.runtime?.onSessionTitle ? { onTitle: opts.runtime.onSessionTitle } : {}),
    ...(opts.runtime?.onEvent ? { onEvent: opts.runtime.onEvent } : {}),
    ...(tasks ? { tasks } : {}),
    ...(mode === 'desktop' ? {} : { surfaces: { report: false, suggest: false } }),
    ...(opts.bdy ? { bdy: opts.bdy } : {}),
    ...(opts.nativeTools ? { nativeTools: opts.nativeTools } : {}),
    ...(opts.nativeShell ? { nativeShell: opts.nativeShell } : {}),
    ...(opts.tree ? { tree: opts.tree } : {}),
    ...(opts.hostRestart ? { hostRestart: opts.hostRestart } : {}),
    ...(opts.archivedSessions ? { archivedSessions: opts.archivedSessions } : {}),
    planFeatureSteps: (sessionId) =>
      modules.isEnabled('spec') && !getRemoteWorkspace(sessionId)
        ? (modules
            .get<{
              planSteps?: () => ReadonlyArray<{
                scaffoldStep: string
                title: string
                stage: 'locate' | 'implement' | 'verify'
              }>
            }>('spec')
            ?.planSteps?.() ?? null)
        : null,
  })
  registerDesktopBuiltinTools(registry, ports, surface)

  /**
   * The project block of ONE root: AGENTS.md / CLAUDE.md up to its git top,
   * falling back to the user's machine-wide files when the project has none.
   * The fallback is labelled so the model does not mistake a global rule for
   * this repository's own.
   */
  const agentsBlockFor = (root: string): string => {
    const md = collectAgentsMd(root)
    return md
      .map(
        (d) =>
          `### ${d.path}${d.global ? '（全局约定：项目内没有 AGENTS.md / CLAUDE.md）' : ''}\n${d.content}`,
      )
      .join('\n\n')
  }
  const mdBlock = agentsBlockFor(config.workspaceRoot)
  // The shell is resolved once, here, and handed to both the prompt and the tool
  // description — the two places the model learns what syntax to write. Reading it
  // separately in each is how they came to disagree with the shell that actually ran.
  //
  // The BASE prompt itself is built per run in `composePrompt`, not cached here:
  // `outputStyle` can change through `/reconfigure`, and a cached string would
  // keep sending the old layout until the kernel was rebuilt.

  // Through the PROMPT PIPELINE, so a plugin can add or drop sections and the
  // `prompt` module's switch still means something: with it off the project block
  // (AGENTS.md / CLAUDE.md) is not injected and the model sees only the base
  // instructions. The assembly runs PER RUN rather than once here — a stage
  // inserted after boot must reach the next run, and caching the string would
  // make the seam dead for exactly the plugin that installed it.
  const promptSections = (root: string = config.workspaceRoot): Record<string, string> => {
    // Read at assembly time: a skill installed mid-session must be advertised on
    // the next run, and the index is cheap (names + one-line descriptions).
    const skills = formatSkillPromptSection(plugins.status())
    // A locally bound project has its OWN AGENTS.md; handing it the host root's
    // would brief the model on an unrelated repository.
    const md = root === config.workspaceRoot ? mdBlock : agentsBlockFor(root)
    return {
      ...(md ? { agents: `## AGENTS.md / CLAUDE.md\n${md}` } : {}),
      // Plugin sections AFTER the project block, in insertion order: a plugin is
      // adding to the program's instructions, and the project's own memory is the
      // more specific context that should come first.
      ...Object.fromEntries(pluginPromptSections),
      ...(skills ? { skills } : {}),
    }
  }
  const contextTokens = config.llm.contextTokens

  /**
   * The prompt a run actually sends, for one conversation.
   *
   * Built per call, never cached: a skill installed mid-session must be
   * advertised on the next run, and the prompt pipeline's stages are read at
   * assembly time. `contextOverheadTokens` composes the same string, so the
   * context meter and the wire cannot disagree about what a request carries.
   */
  const composePrompt = (sessionId?: string): string => {
    const remote = getRemoteWorkspace(sessionId)
    // A local project binding is a different directory on THIS machine, so it
    // changes the root the model must name, exactly like a remote one does.
    const effectiveRoot = boundRootFor(sessionId, config.workspaceRoot)
    // The base prompt carries the workspace and shell the model should assume.
    // Building it with the LOCAL config root while tools run remotely — or in
    // another project — made the model pass paths that its own tools rejected.
    const basePrompt = buildSystemPrompt({
      workspaceRoot: effectiveRoot,
      shell: resolveShellTarget(),
      outputStyle: config.outputStyle,
      // Read off the ports that were actually built: a rule that names a tool the
      // host does not have is an instruction the model cannot carry out.
      surfaces: {
        report: ports.report !== undefined,
        suggest: ports.suggest !== undefined,
        present: opts.present !== undefined,
        tasks: tasks !== null,
        // The design-tree module owns these tools; the prompt rule must follow
        // the module switch, not the host name.
        designTree: registry.list().some((tool) => tool.name === 'cmd::design::open'),
      },
      // Read from a cache refreshed in the background: this function is
      // synchronous and also feeds the context meter on every render.
      git: remote ? undefined : cachedGitInfo(effectiveRoot),
    })
    // Skills are local resources: `skill::read` runs here even when the shell
    // and filesystem tools execute on a remote host, so the index stays.
    const skills = remote ? formatSkillPromptSection(plugins.status()) : ''
    const builtPrompt = pipelines.promptBuild.run({
      base: basePrompt,
      // Sections are LOCAL project context; a remote workspace has its own.
      sections: remote ? (skills ? { skills } : {}) : promptSections(effectiveRoot),
    })
    if (!remote) return builtPrompt.prompt
    // Name what is NOT available here, so the model does not spend a turn on a
    // tool that was hidden for this session. Silent absence reads as "the tool
    // does not exist" and sends it searching.
    const unavailable = registry
      .list()
      .filter((d) => d.scope === 'workspace' && !remotelyAvailable(d.name, sessionId))
      .map((d) => d.name)
    const note = unavailable.length
      ? `\n远端不提供这些只有本机实现的工具：${unavailable.join('、')}；需要它们的效果时，用 shell::exec / fs::* 在远端完成。`
      : ''
    // The command syntax the model must write follows the REMOTE OS and its
    // installed shells, not this machine's. A Windows remote always has
    // PowerShell and may also have Git Bash; the model names which language it
    // wrote instead of the host guessing from syntax.
    const caps = remoteCapabilitiesFor(remote.sshHost)
    const windowsRemote = remoteFlavorOf(remote.root) === 'windows'
    const gitBash = windowsRemote && Boolean(caps?.posixScripts)
    const shellNote = !windowsRemote
      ? ''
      : gitBash
        ? '\n远端是 **Windows**，两种 shell 都可用：**PowerShell**（默认，pwsh 7 / 系统 5.1）与 **Git Bash**（MSYS bash）。用 shell::exec / cmd::task 的 `shell` 参数声明你写的是哪种语法：PowerShell（`Get-ChildItem`、`Remove-Item -LiteralPath`、`Select-Object`、`Start-Sleep`）省略或设 `shell:"powershell"`；POSIX（`for …; do`、`find`、`grep`、`mkdir -p`、`$VAR`、`&&` 管道）设 `shell:"gitbash"`（`posix` 同义）。**不要把两种语法混在同一条命令里**——写哪种就选哪个 shell，拿不准时先写 PowerShell。工作区路径一律 `C:/…`（正斜杠）。整轮快照/代码更改这类内部 POSIX 脚本会自动走 Git Bash。'
        : '\n远端是 **Windows**，默认用 PowerShell（pwsh 7 或系统自带的 5.1）。目前未检测到 Git Bash：请写 PowerShell 语法（`Get-ChildItem`、`New-Item -ItemType Directory -Force`、`Remove-Item -LiteralPath`、`Select-Object -First 40`、`Start-Sleep`），不要用 `ls`/`rm`/`mkdir -p`/`grep`/`head` 或 `for …; do` 循环；工作区路径写成 `C:/…`（正斜杠）。若你确定远端装了 Git for Windows，可以给 shell::exec 设 `shell:"gitbash"` 试一次（不支持会直接报错，不会静默换成别的 shell）。前面关于远端后台任务的 POSIX 示例在这里不适用。'
    return `${builtPrompt.prompt}\n\n## 远程工作区\n本会话绑定远程目标 \`${remote.sshHost}\`，工作区 \`${remote.root}\`。shell / 文件 / code 工具经 waw-remote-agent **RPC** 在远端执行（不是本机 ssh 拼命令）。长命令用 cmd::task / shell::exec background:true，它们会在远端作为后台任务运行并在结束时唤醒本会话。安装/刷新远端 agent 是内部引导，与用户命令无关；若工具报 remote agent unavailable，只重试或换工作区，不要诊断 scp/上传/远端 bin 路径，也不要让用户手动 mkdir 安装。不要改用本机目录，也不要把本机绝对路径传给工具。${note}${shellNote}`
  }

  /**
   * The tool schemas a request advertises.
   *
   * `parallel::*` is a child-only surface: a main run must not spend context on
   * tools it is forbidden to call. The handlers re-check caller identity anyway,
   * so a resumed history cannot smuggle one in.
   */
  /**
   * The engineering-tree pack is offered only where the conversation's project
   * has a `.bdynd`. Asked per advertise, because a session can switch projects:
   * the pack must appear when it becomes usable and disappear when it does not.
   */
  const treePackFor = (sessionId?: string): boolean => {
    if (!opts.tree) return false
    try {
      return opts.tree.isNodeTree(boundRootFor(sessionId, config.workspaceRoot))
    } catch {
      return false
    }
  }
  const treeToolNames = new Set<string>(TREE_TOOL_NAMES)
  const offered = (name: string, sessionId?: string): boolean => {
    if (treeToolNames.has(name) && !treePackFor(sessionId)) return false
    return remotelyAvailable(name, sessionId)
  }

  const toolsForRun = (
    parallel: unknown,
    sessionId?: string,
  ): ReturnType<typeof surface.toOpenAiTools> => {
    const all = surface.toOpenAiTools().filter((tool) => offered(tool.function.name, sessionId))
    if (parallel) return all
    return all.filter((tool) => !tool.function.name.startsWith('parallel::'))
  }
  /** The tool schemas a request advertises, measured once per use. */
  const toolSchemaTokens = (sessionId?: string): number =>
    estimateTokens(
      JSON.stringify(
        surface.toOpenAiTools().filter((tool) => offered(tool.function.name, sessionId)),
      ),
    )

  return {
    registry,
    surface,
    executor,
    plugins,
    modules,
    moduleBridge,
    pipelines,
    chains,
    pluginPromptSections,
    connectors,
    toolGate,
    bundled,
    tasks,
    toolsOpenAi: () => surface.toOpenAiTools(),
    /** What the model may call in ONE conversation: remote-hidden tools removed. */
    toolsFor: (sessionId?: string) => toolsForRun(false, sessionId),
    /**
     * Tokens every request carries besides the transcript: the system prompt
     * (with the skills index) and the advertised tool schemas.
     *
     * The transcript alone is a fraction of a real request — a session with
     * three messages still sends tens of kilobytes of prompt and schemas — so a
     * meter that counts only history understates the window by an order of
     * magnitude and fires compaction late.
     */
    contextOverheadParts: (sessionId?: string) => ({
      promptTokens: estimateTokens(composePrompt(sessionId)),
      toolTokens: toolSchemaTokens(sessionId),
    }),
    contextOverheadTokens: (sessionId?: string): number =>
      estimateTokens(composePrompt(sessionId)) + toolSchemaTokens(sessionId),
    async *run(runParams) {
      // Read the swappable settings HERE, not at composition time: this is what lets
      // /config change the provider or the compaction policy without a reboot.
      // A run may override part of them for its own conversation; fields it does
      // not name keep the LIVE default, so a model scoped to one session does not
      // freeze everyone else's view of the config.
      const rt = runParams.runtime ? { ...opts.runtime, ...runParams.runtime } : opts.runtime
      const effectiveRoot = boundRootFor(runParams.sessionId, config.workspaceRoot)
      const base = composePrompt(runParams.sessionId)
      // A parallel child gets one extra, non-negotiable section: read the parent
      // first, declare conflicts, and finish with a structured result.
      const remotePrompt = runParams.parallel
        ? `${base}\n\n${parallelPromptSection(runParams.parallel)}`
        : base
      // What this request costs before the transcript: the runner folds it into
      // the same `used` the meter and the compaction guards read.
      const overheadTokens = estimateTokens(remotePrompt) + toolSchemaTokens(runParams.sessionId)
      // The two entry seams. `inputEnrich` may add attachments/memory to the
      // prompt or the history; `wakeInject` may add a message the run should see
      // before its first turn (a finished subagent, a due schedule). Both replace
      // the history IN PLACE when they return a new array: the feed holds the
      // same array, and swapping the reference would leave it watching a dead one.
      const enriched = await pipelines.inputEnrich.run({
        prompt: runParams.prompt,
        ...(runParams.sessionId ? { sessionId: runParams.sessionId } : {}),
        messages: runParams.messages,
        ...(runParams.attachments?.length ? { attachments: runParams.attachments } : {}),
      })
      if (enriched.messages !== runParams.messages) {
        runParams.messages.splice(0, runParams.messages.length, ...enriched.messages)
      }
      const woke = pipelines.wakeInject.run({
        ...(runParams.sessionId ? { sessionId: runParams.sessionId } : {}),
        messages: runParams.messages,
      })
      if (woke.messages !== runParams.messages) {
        runParams.messages.splice(0, runParams.messages.length, ...woke.messages)
      }
      yield* runAgent(
        {
          ...runParams,
          prompt: enriched.prompt,
          // Built by the attachment mechanism through `inputEnrich`. Absent means
          // the mechanism is off (or there was nothing to attach), and the runner
          // then sends the typed text only.
          ...(enriched.content ? { userContent: enriched.content } : {}),
          workspaceRoot: effectiveRoot,
          systemPrompt: remotePrompt,
          tools: () => toolsForRun(runParams.parallel, runParams.sessionId),
        },
        {
          llm: rt?.llm ?? llm,
          executor,
          workspaceRoot: effectiveRoot,
          systemPrompt: remotePrompt,
          overheadTokens,
          ...(rt?.fileEdits ? { fileEdits: rt.fileEdits } : {}),
          workspaceChanges: createWorkspaceChanges({
            root: effectiveRoot,
            ...(runParams.sessionId ? { sessionId: runParams.sessionId } : {}),
            signal: runParams.signal,
          }),
          contextTokens: rt?.contextTokens ?? contextTokens,
          autoCompact: rt?.autoCompact ?? true,
          compactThreshold: rt?.compactThreshold ?? 0.85,
          compactionMode: rt?.compactionMode ?? 'extractive',
          contextSummary: rt?.contextSummary,
          hardLimitThreshold: rt?.hardLimitThreshold ?? 0.9,
          ...(rt?.contextCalibration && rt.contextCalibration > 0
            ? { calibration: rt.contextCalibration }
            : {}),
          ...(runParams.runtime?.getContextCalibration
            ? { getContextCalibration: runParams.runtime.getContextCalibration }
            : {}),
          ...(runParams.runtime?.getCompactThreshold
            ? { getCompactThreshold: runParams.runtime.getCompactThreshold }
            : runParams.runtime?.compactThreshold === undefined && opts.runtime
              ? { getCompactThreshold: () => opts.runtime!.compactThreshold ?? 0.85 }
              : {}),
          ...(runParams.runtime?.getContextTokens
            ? { getContextTokens: runParams.runtime.getContextTokens }
            : runParams.runtime?.contextTokens === undefined && opts.runtime
              ? { getContextTokens: () => opts.runtime!.contextTokens ?? contextTokens }
              : {}),
          ...(runParams.runtime?.getAutoCompact
            ? { getAutoCompact: runParams.runtime.getAutoCompact }
            : runParams.runtime?.autoCompact === undefined && opts.runtime
              ? { getAutoCompact: () => opts.runtime!.autoCompact ?? true }
              : {}),
          ...(rt?.saveCompactionArchive ? { saveCompactionArchive: rt.saveCompactionArchive } : {}),
          surface,
          noticeContext: {
            ...(config.llm.baseUrl ? { url: config.llm.baseUrl } : {}),
            model: config.llm.model,
            ...(rt?.noticeContext ?? {}),
          },
          ...(rt?.onSessionTitle ? { onSessionTitle: rt.onSessionTitle } : {}),
          compressedAtStart: rt?.contextCompressed ?? false,
          // The CAPABILITY, so a module switched off mid-session is honoured on
          // the next turn — `autoCompact` alone could never say that.
          compaction: connectors.compaction,
          // The approval gate, on the same rule: read per tool call, so turning
          // it off takes effect without a rebuild.
          hitl: connectors.hitl,
          // Handed in by reference, not copied: a stage a plugin inserts while a
          // run is in flight must take effect on the next item, which is what a
          // plugin toggled from the panel needs.
          itemToBlock,
          // The rest of the seams. Passed as chains rather than resolved values
          // for the same reason: the runner asks them mid-run, so a stage added
          // while a run is in flight is honoured by the next turn.
          turnStart: pipelines.turnStart,
          toolApproval: pipelines.toolApproval,
          compactionPolicy: pipelines.compactionPolicy,
          turnEnd: pipelines.turnEnd,
          runEnd: pipelines.runEnd,
          continuation: pipelines.continuation,
          eventOut: pipelines.eventOut,
        },
      )
    },
  }
}
