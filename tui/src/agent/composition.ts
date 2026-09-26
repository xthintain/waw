// agent/composition.ts — wire registry + tools + llm + surface + executor into a runnable kernel.
import type { AppConfig } from '../config/index.js'
import { resolveLlm } from './llm.js'
import type { LlmProvider } from './llm.js'
import { ToolRegistry } from './tool-registry.js'
import { RunToolSurface } from './tool-surface.js'
import { ToolExecutor } from './tool-executor.js'
import { registerShellExecTool } from './tools/shell-exec.js'
import { registerFsReadFileTool } from './tools/fs-read-file.js'
import { registerFsWriteFileTool } from './tools/fs-write-file.js'
import { registerEchoTool } from './tools/echo.js'
import { registerAskHumanTool } from './tools/ask-human.js'
import { registerToolSearchLoadTools } from './tools/tool-search-load.js'
import { buildSystemPrompt } from './system-prompt.js'
import { resolveShellTarget } from './shell-target.js'
import { collectAgentsMd } from './agents-md.js'
import { runAgent, defaultItemChain } from './runner.js'
import { PluginStore } from '../plugin-hub/store.js'
import { PluginHub } from '../plugin-hub/hub.js'
import { McpConnection } from '../plugin-hub/mcp-client.js'
import { buildTransport } from '../plugin-hub/transports.js'
import { sdkTransports } from '../plugin-hub/sdk-transports.js'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import type { PluginServer, ServerStatus } from '../plugin-hub/types.js'
import type { RunParams, OpenAiTool, StreamBlock } from './types.js'
import type { LlmMessage } from '@waw/llm-compat'
import type { AgentEvent } from '../feed/events.js'
import { ModuleRegistry } from '../core/registry.js'
import { createConnectors } from '../core/connectors.js'
import type { Connectors } from '../core/connectors.js'
import { compactToTarget, tokenCount } from './context.js'
import { normalizeAssistantMarkdown } from '../lib/normalize-markdown.js'
import type { Chain } from '../core/chain.js'
import type { ToolGate } from './tool-surface.js'
import { PluginModuleBridge, type AnyChain, type StageRefusal } from '../plugin/module-bridge.js'
import type { LlmStreamItem } from '@waw/llm-compat'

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
  /** The named pipelines, for the bridge to resolve a plugin's request against. */
  chains(): Record<string, AnyChain | undefined>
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
  toolsOpenAi(): OpenAiTool[]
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
        client: new Client({ name: 'waw-tui', version: '1.0.0' }),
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
  /** Context budget in tokens. */
  contextTokens: number
  /** Compact automatically when the context crosses the threshold. */
  autoCompact: boolean
  /** The fraction of the budget that triggers compaction. */
  compactThreshold: number
}

export function createComposition(
  config: AppConfig,
  opts: {
    /** Live reasoning effort (runtime-switchable from the TUI). */
    reasoningEffort?: () => AppConfig['llm']['reasoningEffort']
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
  // The one pipeline there is so far. More arrive as more of the agent is
  // wrapped; each is a named entry here and nothing else changes.
  const itemToBlock = opts.itemToBlock ?? defaultItemChain()
  /**
   * Is markdown normalization live, asked at the moment a block arrives?
   *
   * Reads the REGISTRY rather than the markdown connector, which is built further
   * down: the connector would have to be captured before it exists, and the
   * absent-is-not-off rule has to be spelled out either way. Same rule the
   * connectors use — no declaration means nobody said, not "off".
   */
  const liveMarkdown = (): boolean => !modules.has('markdown') || modules.isEnabled('markdown')
  /**
   * Markdown normalization sits IN the chain, not at the viewport.
   *
   * It has to be here rather than in `Stream.tsx` for a reason that file has been
   * burned by twice: normalization runs both when MEASURING a row budget and when
   * DRAWING the row, and the two must agree or the frame overflows. Putting the
   * switch between them would make that agreement conditional on the switch being
   * read identically in both places.
   *
   * As a chain stage it runs ONCE, where the text arrives, so everything
   * downstream — measurement, drawing, the snapshot — sees the same string. That
   * is also what makes the switch real: a block that skipped normalization
   * carries raw text everywhere, which is what "off" should look like.
   *
   * INSTALLED UNCONDITIONALLY, and the switch is read INSIDE the stage. This was
   * a conditional insert and it was wrong in the same way the shell tool was: at
   * this point the registry is still EMPTY, because the module set arrives later
   * when `bootstrap` hands the manager's registry over and the feed adopts it.
   * So `isEnabled('markdown')` was false every time and the stage was NEVER
   * installed — markdown normalization was silently off for the entire
   * module-system path, which no test caught because every test passes `modules`
   * in directly and takes the one order where the condition happens to hold.
   *
   * Reading it inside the stage fixes both directions at once: the stage is
   * always present, so flipping the module off stops normalizing on the next
   * item rather than requiring a restart — which a conditional insert cannot do,
   * since a chain stage is installed once and has no removal path here.
   */
  itemToBlock.insert({
    id: 'markdown.normalize',
    stage: (item, next) => {
      const block = next(item)
      if (!liveMarkdown()) return block
      // Only text: a thinking block is the model reasoning with itself, and
      // rewriting it would make the transcript lie about what it thought.
      return block && block.kind === 'text' && typeof block.text === 'string'
        ? { ...block, text: normalizeAssistantMarkdown(block.text) }
        : block
    },
  })
  const llm = resolveLlm(config, opts.reasoningEffort)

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
  const toolGate: ToolGate = {
    offers: (name) => name !== 'shell::exec' || connectors.shell.enabled(),
  }

  const surface = new RunToolSurface(registry, connectors.extern, toolGate)
  const executor = new ToolExecutor(registry, surface, connectors.extern)

  /**
   * The named pipelines a plugin may insert into.
   *
   * BUILT DOWN HERE, AFTER the executor, and that is not tidiness: `toolCall` is
   * the executor's own chain (`executor.toolCall`), so a bag assembled above it
   * could not name it. The two things that consume this bag — the module bridge
   * and the run loop — both take it as a FUNCTION (`chains()`), called long after
   * this line, so their being written earlier would not have worked either; the
   * bag has to be honest about what exists at the moment someone asks.
   *
   * Both entries are wrapped, so each is a seam a plugin can reach:
   *
   *   · `itemToBlock` — what the model SAID: stream item in, renderable block out.
   *   · `toolCall`    — what the model DID: name+args in, result out. New here,
   *     and the reason the ecosystem is now whole: before it, a plugin could see
   *     the transcript but not touch a single tool call.
   */
  const chains = (): Record<string, AnyChain | undefined> => ({
    itemToBlock,
    toolCall: executor.toolCall,
  })
  const moduleBridge = new PluginModuleBridge({
    registry: modules,
    chains,
    ...(opts.onModuleRefusal ? { onRefusal: opts.onModuleRefusal } : {}),
  })

  // The shell tool is ALWAYS registered, and that is a change: it used to be
  // conditional on `modules.has('shell')`, which was read while the registry was
  // still empty — the manager fills it later, when `bootstrap` hands it over. So
  // the condition was false every time and the tool was registered unconditionally
  // anyway, only now with a comment claiming otherwise. Offering is decided by the
  // GATE instead (`offers`), at the moment the tool is advertised.
  registerShellExecTool(registry, config.shellPolicy)
  registerFsReadFileTool(registry, config.workspaceRoot)
  registerFsWriteFileTool(registry, config.workspaceRoot)
  registerEchoTool(registry)
  registerAskHumanTool(registry)
  // The two built-ins that reach the external catalogue. Registered against the
  // hub's FACE, so the built-in side never learns what MCP is.
  registerToolSearchLoadTools((def, handler) => registry.register(def, handler), plugins)

  const md = collectAgentsMd(config.workspaceRoot)
  const mdBlock = md.map((d) => `### ${d.path}\n${d.content}`).join('\n\n')
  // The shell is resolved once, here, and handed to both the prompt and the tool
  // description — the two places the model learns what syntax to write. Reading it
  // separately in each is how they came to disagree with the shell that actually ran.
  const systemPrompt = buildSystemPrompt({
    workspaceRoot: config.workspaceRoot,
    shell: resolveShellTarget(),
  })
  // Through the CONNECTOR, so the prompt module's switch means something: with it
  // off the project block (AGENTS.md / CLAUDE.md) is not injected and the model
  // sees only the base instructions. Done HERE rather than inside
  // `buildSystemPrompt`, because the composition is what read those files — a
  // function that had to know whether it was allowed to use its own arguments
  // would be a stranger shape than one that is handed the block or is not.
  const finalPrompt = mdBlock
    ? connectors.prompt.build(systemPrompt, `## AGENTS.md / CLAUDE.md\n${mdBlock}`)
    : systemPrompt
  const contextTokens = config.llm.contextTokens

  return {
    registry,
    surface,
    executor,
    plugins,
    modules,
    moduleBridge,
    chains,
    connectors,
    toolGate,
    toolsOpenAi: () => surface.toOpenAiTools(),
    run(runParams) {
      // Read the swappable settings HERE, not at composition time: this is what lets
      // /config change the provider or the compaction policy without a reboot.
      const rt = opts.runtime
      return runAgent(
        {
          ...runParams,
          workspaceRoot: config.workspaceRoot,
          systemPrompt: finalPrompt,
          tools: () => surface.toOpenAiTools(),
        },
        {
          llm: rt?.llm ?? llm,
          executor,
          workspaceRoot: config.workspaceRoot,
          systemPrompt: finalPrompt,
          contextTokens: rt?.contextTokens ?? contextTokens,
          autoCompact: rt?.autoCompact ?? true,
          compactThreshold: rt?.compactThreshold ?? 0.85,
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
        },
      )
    },
  }
}
