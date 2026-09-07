// 会话滚动状态：AgentStreamEvent → 滚动块（grok-build 块模型）。
// finalized 数组 append-only（Ink <Static> 契约：只追加不改写），内存靠输出截断 + 老块释放。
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
  toolResultText,
  toolSummary,
  truncateLines,
  type ActiveHitl,
  type ActiveTool,
  type Block,
  type ToolBlock,
} from './blocks.js'

/** LLM 元信息（status-bar 显示；stub=true 显示演示警示） */
export interface LlmMeta {
  model: string
  stub: boolean
}

interface ChatState {
  /** 是否已 resume 快照 hydrate（每会话一次，此后靠实时事件） */
  hydrated: boolean
  /** /clear /  /new /resume 切会话 → <Static key> 重挂载（append-only 数组重置必须伴随重挂载） */
  generation: number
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

  setTools: (tools: ToolDefinition[]) => void
  setLlmMeta: (meta: LlmMeta) => void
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
  /** Ctrl+O：把最近工具块的完整输出追加进滚动流（Static append-only，已打印内容不可改写） */
  expandLastToolOutput: () => void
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

    setTools: (tools) => set({ tools: Object.fromEntries(tools.map((t) => [t.name, t])) }),

    setLlmMeta: (llmMeta) => set({ llmMeta }),

    setSessionTitle: (title) => {
      if (get().sessionTitle !== title) set({ sessionTitle: title })
    },

    setSessionMeta: ({ title }) =>
      set({
        sessionTitle: title,
        hydrated: false,
        generation: get().generation + 1,
        finalized: [],
        releasedUpTo: 0,
        agentText: '',
        thinkingText: '',
        activeTool: null,
        activeHitl: null,
        busy: false,
        requestId: null,
      }),

    hydrateBlocks: (blocks) =>
      set({
        hydrated: true,
        finalized: blocks,
        releasedUpTo: releaseOldOutputs(blocks, 0),
      }),

    runStarted: (requestId) => set({ busy: true, requestId }),

    runFinished: () => set({ busy: false, requestId: null }),

    addUserText: (text) => append({ id: nextBlockId(), kind: 'user', ts: Date.now(), text }),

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
            abandoned.output = '（未等到结果即被打断）'
            append(abandoned)
            set({ activeTool: null })
          }
          const block: ToolBlock = {
            id: event.callId,
            kind: 'tool',
            ts: Date.now(),
            tool: event.tool,
            description: resolveToolDescription(get().tools, event.tool),
            summary: toolSummary(event.tool, event.args),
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
            active.output = '（运行中被打断）'
            append(active)
          }
          append({
            id: nextBlockId(),
            kind: 'system',
            ts: Date.now(),
            text: '已中断',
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
            text: '该工具输出已展开过',
            level: 'info',
          })
          return
        }
        if (b.outputReleased || b.output === undefined) {
          append({
            id: nextBlockId(),
            kind: 'system',
            ts: Date.now(),
            text: `输出正文已释放（超出 ${OUTPUT_RELEASE_AFTER} 块窗口），请在终端缓冲区回看`,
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
          text: `${b.tool} 完整输出（头 ${OUTPUT_HEAD_LINES} 行 + 尾 ${OUTPUT_TAIL_LINES} 行）：\n${truncateLines(b.output, OUTPUT_HEAD_LINES, OUTPUT_TAIL_LINES).text}`,
          level: 'info',
        })
        return
      }
      append({
        id: nextBlockId(),
        kind: 'system',
        ts: Date.now(),
        text: '没有可展开的工具输出',
        level: 'info',
      })
    },

    clearView: () => {
      const state = get()
      process.stdout.write('\x1b[2J\x1b[3J\x1b[H')
      set({
        generation: state.generation + 1,
        finalized: [],
        releasedUpTo: 0,
        agentText: '',
        thinkingText: '',
        activeHitl: null,
      })
    },
  }
})

/** 测试辅助：重置 store 到初始态 */
export function resetChatStoreForTest(): void {
  useChatStore.setState({
    hydrated: false,
    generation: 0,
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
  })
}
