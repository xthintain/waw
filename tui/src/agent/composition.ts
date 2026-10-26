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
import { registerPluginHelpTool } from './tools/plugin-help.js'
import { createDesktopToolPorts } from './desktop-ports/create.js'
import { registerDesktopBuiltinTools } from './tools/desktop/register.js'
import { buildSystemPrompt } from './system-prompt.js'
import { resolveShellTarget } from './shell-target.js'
import { collectAgentsMd } from './agents-md.js'
import { getActiveWorkspace } from './remote-binding.js'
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
import { compressContextExtractively, type ContextSummaryPort } from './context-summary.js'
import { normalizeAssistantMarkdown } from '../lib/normalize-markdown.js'
import type { Chain } from '../core/chain.js'
import type { ToolGate } from './tool-surface.js'
import { PluginModuleBridge, type AnyChain, type StageRefusal } from '../plugin/module-bridge.js'
import type { LlmStreamItem } from '@waw/llm-compat'
import { randomUUID } from 'node:crypto'
import { Scheduler } from './scheduler.js'
import type { SubagentPort } from './desktop-ports/types.js'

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
  /** In-process timers for cmd::scheduler (the feed attaches the run dispatcher). */
  scheduler: Scheduler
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
  /** `summary` uses the background model summary; `extractive` keeps the legacy trim. */
  compactionMode?: 'summary' | 'extractive'
  /** A completed background summary the runner may consume. */
  contextSummary?: ContextSummaryPort
  /** Fraction of the window that forces a synchronous pass (default 0.9). */
  hardLimitThreshold?: number
  /** True when the history entering this run is already summarized. */
  contextCompressed?: boolean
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
      extract: (m, cap, threshold, opts) =>
        compressContextExtractively(m, {
          thresholdTokens: threshold ?? Math.floor(cap * 0.85),
          contextLimitTokens: cap,
          modelSummary: opts?.modelSummary,
          hardLimit: opts?.hardLimit,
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
  const toolGate: ToolGate = {
    offers: (name) => name !== 'shell::exec' || connectors.shell.enabled(),
  }

  const surface = new RunToolSurface(registry, connectors.extern, toolGate)
  const mode: CompositionMode = opts.mode ?? 'cli'
  const executor = new ToolExecutor(
    registry,
    surface,
    connectors.extern,
    mode === 'desktop' ? () => config.toolBlacklist : undefined,
  )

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

  const scheduler = new Scheduler()
  /**
   * Isolated nested run for cmd::subagent.
   *
   * Web reuse is `AgentRunner` in a fresh process-like context. Here the kernel
   * is in-process, so isolation means a fresh history + a fresh ToolExecutor
   * (its own edit ledger) + a surface that cannot recurse into cmd::subagent or
   * block on a human. The tool registry is shared on purpose: that is what makes
   * the subagent able to use the same built-ins.
   */
  const subagentPort: SubagentPort = {
    async run(input, signal) {
      const requested = input.modelId?.trim()
      if (requested && requested !== config.llm.model) {
        return {
          ok: false,
          error: `desktop only runs its active model (${config.llm.model}); requested ${requested}`,
        }
      }
      const workspaceRoot = getActiveWorkspace()?.root || config.workspaceRoot
      const nested = new RunToolSurface(registry, connectors.extern, toolGate)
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
      const nestedExecutor = new ToolExecutor(
        registry,
        nested,
        connectors.extern,
        mode === 'desktop' ? () => config.toolBlacklist : undefined,
      )
      const basePrompt = buildSystemPrompt({
        workspaceRoot,
        shell: resolveShellTarget(),
        toolNames: registry.list().map((t) => t.name),
      })
      const systemPrompt = input.system?.trim()
        ? `${basePrompt}\n\n${input.system.trim()}`
        : basePrompt
      let text = ''
      try {
        for await (const ev of runAgent(
          {
            prompt: input.prompt,
            sessionId: `subagent-${randomUUID()}`,
            signal,
            messages: [],
            tools: () => nested.toOpenAiTools(),
            workspaceRoot,
            systemPrompt,
            ...(typeof input.maxRounds === 'number' && input.maxRounds > 0
              ? { maxRounds: Math.floor(input.maxRounds) }
              : {}),
            // No human is attached to a subagent: approvals resolve to "deny"
            // rather than leaving the nested run blocked forever.
            onHtl: async () => 'no',
          },
          {
            llm: opts.runtime?.llm ?? llm,
            executor: nestedExecutor,
            workspaceRoot,
            systemPrompt,
            contextTokens: opts.runtime?.contextTokens ?? config.llm.contextTokens,
            autoCompact: false,
            compaction: connectors.compaction,
            compactionMode: 'extractive',
            surface: nested,
            itemToBlock,
          },
        )) {
          if (ev.type === 'block' && ev.block.kind === 'text') text += ev.block.text
        }
        return { ok: true, text: text.trim() || '(empty response)' }
      } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : String(err) }
      }
    },
  }

  if (mode === 'desktop') {
    const ports = createDesktopToolPorts({
      config,
      plugins,
      shellPolicy: config.shellPolicy,
      scheduler,
      subagent: subagentPort,
    })
    registerDesktopBuiltinTools(registry, ports)
  } else {
    // Slim CLI surface. Offering is decided by the GATE (`offers`) at advertise time.
    registerShellExecTool(registry, config.shellPolicy)
    registerFsReadFileTool(registry, config.workspaceRoot)
    registerFsWriteFileTool(registry, config.workspaceRoot)
    registerEchoTool(registry)
    registerAskHumanTool(registry)
    registerToolSearchLoadTools((def, handler) => registry.register(def, handler), plugins)
    registerPluginHelpTool((def, handler) => registry.register(def, handler), plugins)
  }

  const md = collectAgentsMd(config.workspaceRoot)
  const mdBlock = md.map((d) => `### ${d.path}\n${d.content}`).join('\n\n')
  // The shell is resolved once, here, and handed to both the prompt and the tool
  // description — the two places the model learns what syntax to write. Reading it
  // separately in each is how they came to disagree with the shell that actually ran.
  const systemPrompt = buildSystemPrompt({
    workspaceRoot: config.workspaceRoot,
    shell: resolveShellTarget(),
    toolNames: registry.list().map((t) => t.name),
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
    scheduler,
    toolsOpenAi: () => surface.toOpenAiTools(),
    run(runParams) {
      // Read the swappable settings HERE, not at composition time: this is what lets
      // /config change the provider or the compaction policy without a reboot.
      const rt = opts.runtime
      const remote = getActiveWorkspace()
      const effectiveRoot = remote?.root || config.workspaceRoot
      // The base prompt carries the workspace and shell the model should assume.
      // Building it with the LOCAL config root while tools run remotely made the
      // model pass local absolute paths into remote shell/fs calls ("path outside
      // workspace") and then fall back to local tools. Rebuild it for the root in
      // force; the local AGENTS.md block is irrelevant to a remote workspace.
      const runPrompt = remote
        ? buildSystemPrompt({
            workspaceRoot: effectiveRoot,
            shell: resolveShellTarget(),
            toolNames: registry.list().map((t) => t.name),
          })
        : finalPrompt
      const remotePrompt = remote
        ? `${runPrompt}\n\n## 远程工作区\n本会话绑定远程目标 \`${remote.sshHost}\`，工作区 \`${remote.root}\`。shell / 文件 / code 工具经 waw-remote-agent **RPC** 在远端执行（不是本机 ssh 拼命令）。安装/刷新远端 agent 是内部引导，与用户命令无关；若工具报 remote agent unavailable，只重试或换工作区，不要诊断 scp/上传/远端 bin 路径，也不要让用户手动 mkdir 安装。不要改用本机目录，也不要把本机绝对路径传给工具。`
        : runPrompt
      return runAgent(
        {
          ...runParams,
          workspaceRoot: effectiveRoot,
          systemPrompt: remotePrompt,
          tools: () => surface.toOpenAiTools(),
        },
        {
          llm: rt?.llm ?? llm,
          executor,
          workspaceRoot: effectiveRoot,
          systemPrompt: remotePrompt,
          contextTokens: rt?.contextTokens ?? contextTokens,
          autoCompact: rt?.autoCompact ?? true,
          compactThreshold: rt?.compactThreshold ?? 0.85,
          compactionMode: rt?.compactionMode ?? 'extractive',
          contextSummary: rt?.contextSummary,
          hardLimitThreshold: rt?.hardLimitThreshold ?? 0.9,
          surface,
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
        },
      )
    },
  }
}
