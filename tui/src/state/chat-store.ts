// 会话滚动状态：AgentStreamEvent → 滚动块（grok-build 块模型）。
// 全屏 alt-screen 形态：finalized 由视口行管线（viewport-lines）按列宽折行渲染；
// 滚动 = scrollOffset（视口底之上的行数，0 = 自动跟随最新）。
// 独立 CLI 形态：运行态由 run-controller 直驱（runStarted/runFinished），无 WS 连接态。
import { create } from 'zustand'
import type { AgentStreamEvent, ToolDefinition } from '@waw/shared-types'
import {
  nextBlockId,
  OUTPUT_HEAD_LINES,
  OUTPUT_RELEASE_AFTER,
  OUTPUT_TAIL_LINES,
  releaseOldOutputs,
  resolveToolDescription,
  resolveToolSource,
  toolResultText,
  toolSummary,
  truncateLines,
  type ActiveHitl,
  type ActiveTool,
  type Block,
  type ToolBlock,
} from './blocks.js'
import type { HubPanelEntry, HubMode } from './hub-panel.js'
import { wrapSelection } from './hub-panel.js'

/** LLM 元信息（status-bar 显示；stub=true 显示演示警示） */
export interface LlmMeta {
  model: string
  stub: boolean
}

/** 顶栏上下文计量：used=估计用量，window=模型窗口（无则只显示 used） */
export interface ContextStats {
  used: number
  window: number | null
}

/** 状态栏插件/工具统计（run-controller 刷新；null = 不显示 plugins/⧉ 段） */
export interface PluginSummary {
  /** hub.list() 非 builtin 中 loaded=true 计数（含 env） */
  connected: number
  /** 未 loaded 且非 error 计数 */
  idle: number
  /** status==='error' 计数 */
  error: number
  /** 激活槽位占用（hub.slots.queue.length）/ 上限（getMaxLoadedPlugins；TUI 恒 ∞） */
  loaded: number
  maxLoaded: number
  /** registry 工具总数 */
  toolCount: number
}

interface ChatState {
  /** 是否已 resume 快照 hydrate（每会话一次，此后靠实时事件） */
  hydrated: boolean
  /** /clear /  /new /resume 切会话 → 视口整体重置 */
  generation: number
  /** 视口滚动：距底部行数（0 = 跟随最新；>0 = 回看历史），resize 后由 slice 钳制兜底 */
  scrollOffset: number
  /** 置顶问题块 id（发送且空闲时置钉；run 结束解除——「完成后折叠」回常规流并回底） */
  pinnedUserId: string | null
  /** 交换视图：headId → -1 实况全量 / 0 折叠存根 / >0 展开自尾部物化 N 行（分块懒加载） */
  exchangeView: Record<string, number>
  /** 交换总结（顺带任务：run 结束后模型一段话总结；存根摘要行展示） */
  exchangeSummaries: Record<string, string>
  sessionTitle: string | null
  tools: Record<string, ToolDefinition>
  llmMeta: LlmMeta | null
  busy: boolean
  requestId: string | null
  /** 流式尾巴（动态区渲染，flush 时固化进 finalized） */
  agentText: string
  thinkingText: string
  activeTool: ActiveTool | null
  activeHitl: ActiveHitl | null
  finalized: Block[]
  /** 老块输出释放游标（配合 releaseOldOutputs） */
  releasedUpTo: number
  /** 顶栏 git：repo 级，不随会话切换重置（刷新时机由 run-controller 定） */
  gitBranch: string | null
  gitAhead: number
  /** 顶栏 ctx：会话级，切会话清 used 保 window */
  contextStats: ContextStats | null
  /** /tools（/hub）库存面板：打开态 + 条目 + 选择 + 展开 + 表单 */
  hubOpen: boolean
  hubEntries: HubPanelEntry[]
  hubSelection: number
  hubExpandedDs: Record<string, boolean>
  hubMode: HubMode
  hubDraft: string
  /** 状态栏插件/工具统计（run-controller 刷新；全局，不随切会话重置） */
  pluginSummary: PluginSummary | null

  openHub: () => void
  closeHub: () => void
  hubSetData: (entries: HubPanelEntry[]) => void
  hubMove: (delta: number) => void
  hubToggleExpand: (pluginId: string) => void
  hubSetMode: (mode: HubMode) => void
  hubSetDraft: (text: string) => void

  setTools: (tools: ToolDefinition[]) => void
  setLlmMeta: (meta: LlmMeta) => void
  setPluginSummary: (summary: PluginSummary | null) => void
  setGitStatus: (status: { branch: string; ahead: number } | null) => void
  setContextStats: (stats: ContextStats | null) => void
  setSessionMeta: (info: { title: string }) => void
  /** 首条消息后由 persist 刷新标题（不重挂载，仅变化时 set） */
  setSessionTitle: (title: string) => void
  /** resume：LlmMessage[] 快照 → finalized（一次性替换 + 重挂载） */
  hydrateBlocks: (blocks: Block[]) => void
  /** run-controller 直驱运行态（本地 runner 不产 run_started/run_ended） */
  runStarted: (requestId: string) => void
  runFinished: () => void
  addUserText: (text: string) => void
  pushSystem: (text: string, level?: 'info' | 'error') => void
  /** 流式尾巴固化（token/thinking → finalized agent/thinking 块） */
  flushStreaming: () => void
  dispatchEvent: (event: AgentStreamEvent) => void
  respondHitlLocally: (answer: string) => void
  /** Ctrl+O：把最近工具块的完整输出追加进视口（历史在视口内，追加即回看） */
  expandLastToolOutput: () => void
  /** 视口滚动：delta 行（正=向上回看）；maxOffset 由视图按当前折行计算传入 */
  scrollViewport: (delta: number, maxOffset: number) => void
  /** 回到底部并恢复跟随（发消息/PgDn 到底） */
  scrollToBottom: () => void
  /** 折叠/展开交换：折叠存根 ↔ 展开首屏一页（pageLines 由视图按视口高传入） */
  toggleExchange: (headId: string, pageLines: number) => void
  /** 展开态增载 chunkLines 行（上滚到 ⋯ 标记触发；底锚偏移下加载不跳屏） */
  loadMoreExchange: (headId: string, chunkLines: number) => void
  /** 交换总结落库（run-controller 顺带任务回填；存根摘要行展示） */
  setExchangeSummary: (headId: string, summary: string) => void
  clearView: () => void
}

function pushFinalized(blocks: Block[], block: Block): Block[] {
  const prev = blocks[blocks.length - 1]
  // 用户设定：工具调用之间加明确分割线
  if (prev?.kind === 'tool' && block.kind === 'tool') block.separatorBefore = true
  return [...blocks, block]
}

export const useChatStore = create<ChatState>((set, get) => {
  /** 把用户/system 块推入 finalized 并推进释放游标 */
  const append = (block: Block): void => {
    const state = get()
    const finalized = pushFinalized(state.finalized, block)
    set({
      finalized,
      releasedUpTo: releaseOldOutputs(finalized, state.releasedUpTo),
    })
  }

  return {
    hydrated: false,
    generation: 0,
    scrollOffset: 0,
    pinnedUserId: null,
    exchangeView: {},
    exchangeSummaries: {},
    sessionTitle: null,
    tools: {},
    llmMeta: null,
    busy: false,
    requestId: null,
    agentText: '',
    thinkingText: '',
    activeTool: null,
    activeHitl: null,
    finalized: [],
    releasedUpTo: 0,
    gitBranch: null,
    gitAhead: 0,
    contextStats: null,
    hubOpen: false,
    hubEntries: [],
    hubSelection: 0,
    hubExpandedDs: {},
    hubMode: 'browse',
    hubDraft: '',
    pluginSummary: null,

    openHub: () => set({ hubOpen: true, hubMode: 'browse', hubDraft: '', hubSelection: 0 }),
    closeHub: () => set({ hubOpen: false, hubMode: 'browse', hubDraft: '' }),
    hubSetData: (hubEntries) =>
      set({
        hubEntries,
        hubSelection: Math.min(get().hubSelection, Math.max(0, hubEntries.length - 1)),
      }),
    hubMove: (delta) =>
      set({
        hubSelection: wrapSelection(get().hubSelection, get().hubEntries.length, delta),
      }),
    hubToggleExpand: (pluginId) => {
      const next = { ...get().hubExpandedDs }
      if (next[pluginId]) delete next[pluginId]
      else next[pluginId] = true
      set({ hubExpandedDs: next })
    },
    hubSetMode: (hubMode) => set({ hubMode, hubDraft: '' }),
    hubSetDraft: (hubDraft) => set({ hubDraft }),

    setTools: (tools) => set({ tools: Object.fromEntries(tools.map((t) => [t.name, t])) }),

    setLlmMeta: (llmMeta) => set({ llmMeta }),

    setPluginSummary: (pluginSummary) => set({ pluginSummary }),

    setGitStatus: (status) =>
      set({ gitBranch: status?.branch ?? null, gitAhead: status?.ahead ?? 0 }),

    setContextStats: (contextStats) => set({ contextStats }),

    setSessionTitle: (title) => {
      if (get().sessionTitle !== title) set({ sessionTitle: title })
    },

    setSessionMeta: ({ title }) =>
      set({
        sessionTitle: title,
        hydrated: false,
        generation: get().generation + 1,
        scrollOffset: 0,
        pinnedUserId: null,
        exchangeView: {},
        exchangeSummaries: {},
        finalized: [],
        releasedUpTo: 0,
        agentText: '',
        thinkingText: '',
        activeTool: null,
        activeHitl: null,
        busy: false,
        requestId: null,
        // 切会话：ctx 用量清零但保留模型窗口（repo 级 git 状态不动）
        contextStats: get().contextStats ? { used: 0, window: get().contextStats!.window } : null,
        // 面板不跨会话
        hubOpen: false,
        hubEntries: [],
        hubSelection: 0,
        hubExpandedDs: {},
        hubMode: 'browse',
        hubDraft: '',
      }),

    hydrateBlocks: (blocks) =>
      set({
        hydrated: true,
        finalized: blocks,
        releasedUpTo: releaseOldOutputs(blocks, 0),
      }),

    runStarted: (requestId) => set({ busy: true, requestId }),

    /** run 结束：解除置顶、折叠本交换（存根化）并回底——「完成后折叠」（用户设定） */
    runFinished: () => {
      const { pinnedUserId, exchangeView } = get()
      const nextView = { ...exchangeView }
      if (pinnedUserId) nextView[pinnedUserId] = 0
      set({
        busy: false,
        requestId: null,
        pinnedUserId: null,
        scrollOffset: 0,
        exchangeView: nextView,
        // 面板不跨 run（用户设定：run 结束回常规视口）
        hubOpen: false,
        hubMode: 'browse',
        hubDraft: '',
      })
    },

    addUserText: (text) => {
      const block = { id: nextBlockId(), kind: 'user', ts: Date.now(), text } as const
      append(block)
      // 发消息 = 回底跟随 + 本交换实况全量；空闲时置顶本条
      //（运行中插队的消息开新交换、同样实况，但不抢钉——保持当前问题钉顶）
      const view = { ...get().exchangeView, [block.id]: -1 }
      set({
        scrollOffset: 0,
        pinnedUserId: get().busy ? get().pinnedUserId : block.id,
        exchangeView: view,
      })
    },

    pushSystem: (text, level = 'info') =>
      append({ id: nextBlockId(), kind: 'system', ts: Date.now(), text, level }),

    flushStreaming: () => {
      const state = get()
      if (state.thinkingText) {
        append({
          id: nextBlockId(),
          kind: 'thinking',
          ts: Date.now(),
          text: state.thinkingText,
        })
      }
      if (state.agentText) {
        append({ id: nextBlockId(), kind: 'agent', ts: Date.now(), text: state.agentText })
      }
      if (state.thinkingText || state.agentText) set({ thinkingText: '', agentText: '' })
    },

    dispatchEvent: (event) => {
      const state = get()
      switch (event.type) {
        case 'token': {
          set({ agentText: state.agentText + event.text })
          return
        }
        case 'thinking': {
          set({ thinkingText: state.thinkingText + event.text })
          return
        }
        case 'tool_call': {
          state.flushStreaming()
          // 前一个工具未收到 result（异常路径）：按中断收尾，避免悬挂「运行中」
          if (state.activeTool) {
            const abandoned = state.activeTool
            abandoned.status = 'error'
            abandoned.output = '(interrupted before result)'
            append(abandoned)
            set({ activeTool: null })
          }
          const source = resolveToolSource(get().tools, event.tool)
          const block: ToolBlock = {
            id: event.callId,
            kind: 'tool',
            ts: Date.now(),
            tool: event.tool,
            description: resolveToolDescription(get().tools, event.tool),
            summary: toolSummary(event.tool, event.args),
            pluginId: source?.pluginId,
            pluginName: source?.pluginName,
            status: 'running',
            startedAt: Date.now(),
            expanded: false,
          }
          set({ activeTool: block })
          return
        }
        case 'tool_result': {
          const active = get().activeTool
          const output = toolResultText(event.result)
          const done: ToolBlock = {
            ...(active && active.id === event.callId
              ? active
              : {
                  id: event.callId,
                  kind: 'tool' as const,
                  ts: Date.now(),
                  tool: 'unknown',
                  status: 'ok' as const,
                  startedAt: Date.now(),
                  expanded: false,
                }),
            status: event.result.isError ? 'error' : 'ok',
            output,
            outputTotalLines: output.split('\n').length,
            elapsedMs: Date.now() - (active?.startedAt ?? Date.now()),
          }
          append(done)
          set({ activeTool: null })
          return
        }
        case 'human_in_the_loop': {
          get().flushStreaming()
          set({
            activeHitl: {
              callId: event.callId,
              prompt: event.prompt,
              kind: event.kind ?? 'prompt',
              command: event.shell?.command,
              matchedRule: event.shell?.matchedRule,
            },
          })
          return
        }
        case 'done': {
          get().flushStreaming()
          set({ busy: false })
          return
        }
        case 'error': {
          get().flushStreaming()
          append({
            id: nextBlockId(),
            kind: 'system',
            ts: Date.now(),
            text: `✗ ${event.message}`,
            level: 'error',
          })
          set({ busy: false })
          return
        }
        case 'interrupted': {
          get().flushStreaming()
          const active = get().activeTool
          if (active) {
            active.status = 'error'
            active.output = '(interrupted while running)'
            append(active)
          }
          append({
            id: nextBlockId(),
            kind: 'system',
            ts: Date.now(),
            text: 'interrupted',
            level: 'info',
          })
          set({ busy: false, activeTool: null })
          return
        }
        default:
          // run_started/run_ended/context_stats/queued/memory_sync 等平台事件：
          // 本地 runner 不产；运行态由 run-controller 的 runStarted/runFinished 直驱
          return
      }
    },

    respondHitlLocally: (answer) => {
      const active = get().activeHitl
      if (!active) return
      append({
        id: nextBlockId(),
        kind: 'hitl',
        ts: Date.now(),
        prompt: active.prompt,
        hitlKind: active.kind,
        command: active.command,
        answer,
      })
      set({ activeHitl: null })
    },

    expandLastToolOutput: () => {
      const state = get()
      for (let i = state.finalized.length - 1; i >= 0; i -= 1) {
        const b = state.finalized[i]
        if (!b || b.kind !== 'tool') continue
        if (b.expanded) {
          append({
            id: nextBlockId(),
            kind: 'system',
            ts: Date.now(),
            text: 'Tool output already expanded',
            level: 'info',
          })
          return
        }
        if (b.outputReleased || b.output === undefined) {
          append({
            id: nextBlockId(),
            kind: 'system',
            ts: Date.now(),
            text: `Output released (outside ${OUTPUT_RELEASE_AFTER}-block window) — full text in the session JSONL`,
            level: 'info',
          })
          return
        }
        // 只标记防重复展开；完整输出以新块追加（append-only 契约）
        const copy = [...state.finalized]
        copy[i] = { ...b, expanded: true }
        set({ finalized: copy })
        append({
          id: nextBlockId(),
          kind: 'system',
          ts: Date.now(),
          text: `${b.tool} full output (head ${OUTPUT_HEAD_LINES} + tail ${OUTPUT_TAIL_LINES} lines):\n${truncateLines(b.output, OUTPUT_HEAD_LINES, OUTPUT_TAIL_LINES).text}`,
          level: 'info',
        })
        return
      }
      append({
        id: nextBlockId(),
        kind: 'system',
        ts: Date.now(),
        text: 'No expandable tool output',
        level: 'info',
      })
    },

    scrollViewport: (delta, maxOffset) => {
      const next = Math.max(0, Math.min(get().scrollOffset + delta, Math.max(0, maxOffset)))
      set({ scrollOffset: next })
    },

    scrollToBottom: () => set({ scrollOffset: 0 }),

    toggleExchange: (headId, pageLines) => {
      const current = get().exchangeView[headId] ?? 0
      // 实况（-1）与展开（>0）一律折叠为 0；折叠（0）展开为首屏一页
      const view = { ...get().exchangeView, [headId]: current !== 0 ? 0 : pageLines }
      set({ exchangeView: view })
    },

    loadMoreExchange: (headId, chunkLines) => {
      const current = get().exchangeView[headId] ?? 0
      if (current <= 0) return // 折叠/实况不参与懒加载
      set({ exchangeView: { ...get().exchangeView, [headId]: current + chunkLines } })
    },

    setExchangeSummary: (headId, summary) =>
      set({ exchangeSummaries: { ...get().exchangeSummaries, [headId]: summary } }),

    clearView: () => {
      const state = get()
      process.stdout.write('\x1b[2J\x1b[3J\x1b[H')
      set({
        generation: state.generation + 1,
        scrollOffset: 0,
        pinnedUserId: null,
        exchangeView: {},
        exchangeSummaries: {},
        finalized: [],
        releasedUpTo: 0,
        agentText: '',
        thinkingText: '',
        activeHitl: null,
        hubOpen: false,
        hubMode: 'browse',
        hubDraft: '',
      })
    },
  }
})

/** 测试辅助：重置 store 到初始态 */
export function resetChatStoreForTest(): void {
  useChatStore.setState({
    hydrated: false,
    generation: 0,
    scrollOffset: 0,
    pinnedUserId: null,
    exchangeView: {},
    exchangeSummaries: {},
    sessionTitle: null,
    tools: {},
    llmMeta: null,
    busy: false,
    requestId: null,
    agentText: '',
    thinkingText: '',
    activeTool: null,
    activeHitl: null,
    finalized: [],
    releasedUpTo: 0,
    gitBranch: null,
    gitAhead: 0,
    contextStats: null,
    hubOpen: false,
    hubEntries: [],
    hubSelection: 0,
    hubExpandedDs: {},
    hubMode: 'browse',
    hubDraft: '',
    pluginSummary: null,
  })
}
