// 运行控制器：composition（进程内 agent 内核）↔ chat-store（UI 状态）之间的驱动层。
// 单一职责：转译「用户输入 → run/命令」与「事件 → store」，持会话 id/HITL 桥/中断管道。
// 形态对齐原 session-controller（send/interrupt/respondHitl/shutdown），UI 层零改动。
import { randomUUID } from 'node:crypto'
import { SHELL_HITL_DENY } from '@waw/shared-types'
import type { McpHubConfig, PendingHitl } from '@waw/shared-types'
import type { TuiConfig } from '../config/env.js'
import type { AgentComposition } from '../agent/composition.js'
import {
  estimateContextTokens,
  llmUserText,
  type LlmMessage,
  type LlmStreamItem,
} from '../agent/llm.js'
import { ActionQueue } from '../agent/action-queue.js'
import { RunToolSurface } from '../agent/tools/tool-surface.js'
import { PROTECTED_TOOL_NAMES } from '../agent/tools/tool-management.tools.js'
import { BUILTIN_PLUGIN_ID } from '../agent/tools/builtin-ids.js'
import {
  blocksFromLlmMessages,
  listSessions,
  loadSession,
  newSessionMeta,
  saveSession,
  type SessionMeta,
} from '../local/history.js'
import { readGitStatus } from './git-status.js'
import { useChatStore } from './chat-store.js'
import {
  actionReceipt,
  assembleEntries,
  parseConfigureDraft,
  type HubAction,
  type HubPanelEntry,
} from './hub-panel.js'
import { HELP_TEXT, parseCommand, type ChatCommand } from './commands.js'
import { layerLogger } from '../logging/index.js'

const log = layerLogger('run-controller', 'run', 'basic')

/** /resume 列表最多展示条数 */
const RESUME_LIST_LIMIT = 20

function formatTime(ms: number): string {
  const d = new Date(ms)
  const pad = (n: number): string => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`
}

/** 流式收文本（总结顺带任务用：只取 text 项） */
async function collectStreamText(stream: AsyncIterable<LlmStreamItem>): Promise<string> {
  let out = ''
  for await (const item of stream) {
    if (item.type === 'text') out += item.text
  }
  return out
}

export class RunController {
  private sessionId: string | null = null
  private messages: LlmMessage[] = []
  private readonly actionQueue = new ActionQueue()
  private abort: AbortController | null = null
  /** HITL 等待桥：runner await onHtl 时挂上，respondHitl 时解除 */
  private pendingHitl: ((answer: string) => void) | null = null
  private bootstrapped = false

  constructor(
    private readonly composition: AgentComposition,
    private readonly config: TuiConfig,
  ) {}

  /** 启动装配：恢复最近会话 + 注入工具目录/LLM 元信息 + stub 警示 */
  async bootstrap(): Promise<void> {
    if (this.bootstrapped) return
    this.bootstrapped = true
    const chat = useChatStore.getState()
    chat.setTools(this.composition.registry.list())
    chat.setLlmMeta({
      model: this.composition.llm?.model ?? 'stub-llm',
      stub: !this.composition.llm,
    })

    const sessions = listSessions(this.config.sessionsDir)
    const latest = sessions[0]
    if (latest) {
      this.switchToSession(latest, {
        notice: `Resumed latest session: ${latest.title} (/resume to switch)`,
      })
    } else {
      this.startNewSession()
    }
    if (!this.composition.llm) {
      chat.pushSystem(
        '⚠ No LLM apiKey configured — running stub demo mode (set llm.apiKey in ~/.waw/tui/config.json or WAW_LLM_API_KEY)',
        'error',
      )
    }
    this.refreshGit()
    this.refreshPluginSummary()
    log.info(
      {
        event: 'controller.bootstrap',
        sessions: sessions.length,
        resumedId: latest?.id,
        stub: !this.composition.llm,
      },
      'run controller bootstrapped',
    )
  }

  /** 用户输入入口：命令本地处理；消息开 run；运行中入队插队 */
  async send(text: string): Promise<void> {
    const input = text.trim()
    if (!input) return
    const command = parseCommand(input)
    if (command) {
      this.handleCommand(command)
      return
    }
    // 防御：未经 bootstrap 直接发消息（bootstrap 已建会话时跳过）——
    // 先建会话（重置滚动流）再落用户块，避免 setSessionMeta 清掉刚追加的 user 块
    if (!this.sessionId) this.startNewSession()
    const chat = useChatStore.getState()
    chat.addUserText(input)
    if (chat.busy) {
      this.actionQueue.pushUser(input)
      chat.pushSystem('Queued — will run when the current run finishes')
      return
    }
    await this.startRun(input)
  }

  interrupt(): void {
    this.abort?.abort()
    log.info({ event: 'controller.interrupt' }, 'run interrupt requested')
  }

  /** HITL 作答（shell 审批 y/n 或 ask_human 文本）：落块 + 解锁 runner */
  respondHitl(answer: string): void {
    useChatStore.getState().respondHitlLocally(answer)
    this.pendingHitl?.(answer)
    this.pendingHitl = null
  }

  /** 退出收尾：运行中先中断（落盘已由 onMessagesUpdate 每轮保证）；
   *  插件 hub dispose 关全部 stdio 子进程——fire-and-forget 不阻塞退出（cli.ts 随后 process.exit）。 */
  shutdown(): void {
    if (useChatStore.getState().busy) this.interrupt()
    void this.composition.pluginHub
      ?.dispose()
      .catch((err) => log.warn({ err: String(err) }, 'plugin hub dispose failed'))
    log.info({ event: 'controller.shutdown' }, 'run controller shutdown')
  }

  /** 库存面板键位动作入口（chat-view useInput 路由 → 本方法）：
   *  移动/展开/关闭/表单模式为纯 store 动作；hub 变更类动作委托 hub/toolDisables 后
   *  刷新面板数据 + pushSystem 单行回执（幂等 + 护栏：protected/readonly 不执行）。 */
  async hubAction(action: HubAction): Promise<void> {
    const chat = useChatStore.getState()
    const sel = chat.hubEntries[chat.hubSelection]
    switch (action.type) {
      case 'move':
        chat.hubMove(action.delta)
        return
      case 'expand':
        if (sel?.kind === 'plugin') chat.hubToggleExpand(sel.id)
        return
      case 'close':
        chat.closeHub()
        return
      case 'configure':
        if (sel?.kind === 'plugin' && !sel.readonly) chat.hubSetMode('configure')
        return
      case 'import':
        chat.hubSetMode('import')
        return
      case 'cancel':
        chat.hubSetMode('browse')
        return
      case 'submit':
        await this.submitHubForm()
        return
      default:
        await this.runHubCommand(action)
    }
  }

  // -------------------------------------------------------------------------

  private async startRun(input: string): Promise<void> {
    const chat = useChatStore.getState()
    const requestId = randomUUID()
    chat.runStarted(requestId)

    this.abort = new AbortController()
    const { signal } = this.abort
    const sessionId = this.sessionId!
    // 每 run 一个工具广告面（usage=composition.pluginHub：按插件 useCount 排序 briefs）；
    // 从 composition.toolDisables 重放本会话禁用名单。
    const surface = new RunToolSurface(this.composition.registry, this.composition.pluginHub)
    for (const n of this.composition.toolDisables.list(sessionId)) surface.disable(n)
    const onAbortHitl = (): void => {
      // 中断时解除 HITL 等待：resolve DENY 让 runner 走 interrupted 收尾
      this.pendingHitl?.(SHELL_HITL_DENY)
      this.pendingHitl = null
    }
    signal.addEventListener('abort', onAbortHitl, { once: true })

    try {
      const runner = this.composition.runner
      const llm = this.composition.llm
      for await (const event of runner.run({
        input,
        history: this.messages,
        requestId,
        sessionId,
        signal,
        interruptReason: 'user_interrupt',
        toolSurface: surface,
        tools: () => surface.toOpenAiTools(),
        actionQueue: this.actionQueue,
        llmOptions: {
          systemPrompt: this.composition.buildSystemPrompt(),
          reasoningEffort: llm?.reasoningEffort,
        },
        onHtl: (hitl: PendingHitl) => this.waitHitl(hitl),
        onMessagesUpdate: (messages) => this.persist(messages),
      })) {
        useChatStore.getState().dispatchEvent(event)
      }
    } catch (err) {
      // 运行期 LLM/流异常：不静默——按标准「TUI 报错 + 结构化日志」处理，
      // 清理交由下方 finally（runFinished/abort/刷新），不 rethrow 避免 unhandledRejection 裸退。
      const message = err instanceof Error ? err.message : String(err)
      log.error(
        {
          event: 'agent.run.error',
          err: message,
          requestId,
          sessionId,
          messageCount: this.messages.length,
        },
        'agent run failed',
      )
      chat.pushSystem(`run failed: ${message}`, 'error')
    } finally {
      // 置钉头要在 runFinished（折叠/解钉）之前读走
      const headId = useChatStore.getState().pinnedUserId
      this.abort = null
      this.pendingHitl = null
      this.actionQueue.clear()
      useChatStore.getState().runFinished()
      // run 结束刷新 git（模型可能通过 shell 检出/提交）——每 run 一次，非逐帧
      this.refreshGit()
      this.refreshPluginSummary()
      // 顺带任务：本交换一段话总结（fire-and-forget，不阻塞下一 run；失败静默）
      void this.summarizeExchange(headId)
    }
  }

  /**
   * 顺带任务（用户设定）：run 结束后让模型一段话总结本交换，回填存根摘要行。
   * 无 LLM（stub 模式）跳过——存根回退行数统计。
   */
  private async summarizeExchange(headId: string | null): Promise<void> {
    const llm = this.composition.llm
    if (!headId || !llm) return
    try {
      const exchange = this.exchangeSlice(this.messages)
      if (!exchange) return
      const summary = await collectStreamText(
        llm.provider.stream(
          [
            {
              role: 'user',
              content: `Summarize the following exchange in one short line (max 12 words, same language as the assistant answer). Reply with only the summary line.\n\n${exchange}`,
            },
          ],
          new AbortController().signal,
        ),
      )
      const text = summary.replace(/\s+/g, ' ').trim().slice(0, 120)
      if (text) useChatStore.getState().setExchangeSummary(headId, text)
    } catch (err) {
      log.info(
        { err: String(err), headId, event: 'controller.summarize.failed' },
        'exchange summary skipped',
      )
    }
  }

  /** 本交换消息切片（最后一条 user 起）：压平为 Q/A 文本供总结 */
  private exchangeSlice(messages: LlmMessage[]): string {
    let lastUser = -1
    for (let i = messages.length - 1; i >= 0; i -= 1) {
      if (messages[i]?.role === 'user') {
        lastUser = i
        break
      }
    }
    if (lastUser < 0) return ''
    const parts: string[] = []
    for (const m of messages.slice(lastUser)) {
      if (m.role === 'user') {
        const q = llmUserText(m.content).trim()
        if (q) parts.push(`Q: ${q}`)
      } else if (m.role === 'assistant' && m.content?.trim()) {
        parts.push(`A: ${m.content.trim()}`)
      }
    }
    return parts.join('\n').slice(0, 8000)
  }

  /** HITL Promise 桥：挂起等 respondHitl；同一时刻只会有一个 HITL（runner 串行） */
  private waitHitl(hitl: PendingHitl): Promise<string> {
    log.info(
      { requestId: hitl.callId, kind: hitl.kind, event: 'controller.hitl.wait' },
      'hitl pending',
    )
    return new Promise<string>((resolve) => {
      this.pendingHitl = (answer) => resolve(answer)
    })
  }

  /** 镜像消息 + JSONL 落盘（runner 每轮 notify 调；全量重写，幂等）+ 顶栏 ctx 计量更新 */
  private persist(messages: LlmMessage[]): void {
    this.messages = messages
    this.updateContextStats(messages)
    if (!this.sessionId) return
    try {
      const meta = saveSession(this.config.sessionsDir, this.sessionId, messages)
      useChatStore.getState().setSessionTitle(meta.title)
    } catch (err) {
      log.error(
        { err: err instanceof Error ? err.message : String(err), event: 'history.save.failed' },
        'session save failed',
      )
    }
  }

  /** 顶栏 ctx：字符/4 估计（供应商不回传 usage 的兜底）；无 LLM 且无消息 → 不显示 */
  private updateContextStats(messages: LlmMessage[]): void {
    const window = this.composition.llm?.contextTokens ?? null
    if (window == null && messages.length === 0) return
    useChatStore.getState().setContextStats({ used: estimateContextTokens(messages), window })
  }

  /** 顶栏 git：零 spawn 读分支 + best-effort ahead（非 git 仓库 → 清空） */
  private refreshGit(): void {
    useChatStore.getState().setGitStatus(readGitStatus(this.config.workspaceRoot))
  }

  /** 状态栏插件电平/工具计数：hub.list 非 builtin 三态 + loadSummary + registry 总数 */
  private refreshPluginSummary(): void {
    try {
      const entries = this.composition.pluginHub.list().filter((e) => e.id !== BUILTIN_PLUGIN_ID)
      const slots = this.composition.pluginHub.loadSummary()
      useChatStore.getState().setPluginSummary({
        connected: entries.filter((e) => e.loaded).length,
        idle: entries.filter((e) => !e.loaded && e.status !== 'error').length,
        error: entries.filter((e) => e.status === 'error').length,
        loaded: slots.loaded,
        maxLoaded: slots.max,
        toolCount: this.composition.registry.list().length,
      })
    } catch (err) {
      // 状态栏是装饰：hub/registry 读取失败不顶替主流程异常，降级为日志
      log.warn({ err: String(err) }, 'refreshPluginSummary failed')
    }
  }

  // —— 命令 ------------------------------------------------------------------

  private handleCommand(command: ChatCommand): void {
    const chat = useChatStore.getState()
    switch (command.type) {
      case 'new':
        this.startNewSession(command.title)
        return
      case 'resume':
        this.handleResume(command.pick)
        return
      case 'clear':
        chat.clearView()
        return
      case 'help':
        chat.pushSystem(HELP_TEXT)
        return
      case 'tools':
        this.openHubPanel()
        return
      default:
        chat.pushSystem(`Unknown command: /${command.name} (/help for available commands)`)
    }
  }

  /** /tools（/hub）：打开面板并装配（同步；hub/registry/toolDisables 均为内存读） */
  private openHubPanel(): void {
    const chat = useChatStore.getState()
    chat.openHub()
    chat.hubSetData(this.currentHubEntries())
  }

  /** 面板数据装配：hub.list（含 builtin，assemble 过滤）→ 插件段 + registry → 工具段 */
  private currentHubEntries(): HubPanelEntry[] {
    const chat = useChatStore.getState()
    return assembleEntries({
      hubEntries: this.composition.pluginHub.list(),
      tools: this.composition.registry.list(),
      disabled: this.sessionId ? this.composition.toolDisables.list(this.sessionId) : [],
      activeTool: chat.activeTool?.tool ?? null,
      protectedNames: Array.from(PROTECTED_TOOL_NAMES),
      sessionId: this.sessionId ?? '',
    })
  }

  /** 面板 hub 变更类动作：委托 hub/toolDisables + 回执 + 刷新。异常不达标时 error 回执。 */
  private async runHubCommand(action: HubAction): Promise<void> {
    const chat = useChatStore.getState()
    const sel = chat.hubEntries[chat.hubSelection]
    if (!sel) return
    const receipt = actionReceipt(action, chat.hubEntries, chat.hubSelection)
    try {
      switch (action.type) {
        case 'load': {
          if (sel.kind === 'plugin' && !sel.loaded) {
            await this.composition.pluginHub.loadPlugin(sel.id)
          }
          break
        }
        case 'remove': {
          if (sel.kind === 'plugin') await this.composition.pluginHub.remove(sel.id)
          break
        }
        case 'reload': {
          if (sel.kind === 'plugin') await this.composition.pluginHub.reloadOne(sel.id)
          break
        }
        case 'enable': {
          if (sel.kind === 'tool' && this.sessionId && sel.state === 'disabled') {
            this.composition.toolDisables.enable(this.sessionId, [sel.name])
          }
          break
        }
        case 'disable': {
          if (sel.kind === 'tool' && this.sessionId && sel.state === 'enabled') {
            this.composition.toolDisables.disable(this.sessionId, [sel.name])
          }
          break
        }
        default:
          return
      }
    } catch (err) {
      chat.pushSystem(
        `${action.type} failed: ${err instanceof Error ? err.message : String(err)}`,
        'error',
      )
      return
    }
    if (receipt) chat.pushSystem(receipt)
    chat.hubSetData(this.currentHubEntries())
    this.refreshPluginSummary()
  }

  /** Enter 提交（configure/import 表单）：解析 hubDraft → hub.update / importFromConfig */
  private async submitHubForm(): Promise<void> {
    const chat = useChatStore.getState()
    if (chat.hubMode === 'configure') {
      await this.submitConfigure(chat)
      return
    }
    await this.submitImport(chat)
  }

  private async submitConfigure(chat: ReturnType<typeof useChatStore.getState>): Promise<void> {
    const sel = chat.hubEntries[chat.hubSelection]
    if (sel?.kind !== 'plugin') {
      chat.hubSetMode('browse')
      return
    }
    const parsed = parseConfigureDraft(chat.hubDraft)
    if (!parsed.ok) {
      chat.pushSystem(`configure failed: ${parsed.error}`, 'error')
      return
    }
    // env 仅 MCP 插件；config 其余字段原样保留（只合并 env），不动 command/args
    let config: McpHubConfig | undefined
    if (Object.keys(parsed.env).length > 0) {
      if (sel.pluginKind !== 'mcp') {
        chat.pushSystem('configure failed: env only supported for mcp plugins', 'error')
        return
      }
      const current = this.composition.pluginHub.get(sel.id)
      const curCfg = current?.config as McpHubConfig | undefined
      config = {
        ...(curCfg ?? { command: '' }),
        env: { ...(curCfg?.env ?? {}), ...parsed.env },
      }
    }
    try {
      await this.composition.pluginHub.update(sel.id, {
        description: parsed.description,
        config,
      })
    } catch (err) {
      chat.pushSystem(
        `configure failed: ${err instanceof Error ? err.message : String(err)}`,
        'error',
      )
      return
    }
    chat.pushSystem(`configured ${sel.name}`)
    chat.hubSetMode('browse')
    chat.hubSetData(this.currentHubEntries())
    this.refreshPluginSummary()
  }

  private async submitImport(chat: ReturnType<typeof useChatStore.getState>): Promise<void> {
    try {
      const result = await this.composition.pluginHub.importFromConfig({
        content: chat.hubDraft,
        source: 'auto',
        onExists: 'skip',
      })
      const installed = result.installed.length
      const suffix =
        result.errors.length > 0
          ? ` (errors: ${result.errors
              .slice(0, 2)
              .map((e) => e.message)
              .join('; ')})`
          : ''
      chat.pushSystem(
        `imported ${installed} plugin${installed === 1 ? '' : 's'}; skipped ${result.skipped.length}; errors ${result.errors.length}${suffix}`,
      )
    } catch (err) {
      chat.pushSystem(`import failed: ${err instanceof Error ? err.message : String(err)}`, 'error')
      return
    }
    chat.hubSetMode('browse')
    chat.hubSetData(this.currentHubEntries())
    this.refreshPluginSummary()
  }

  private handleResume(pick?: string): void {
    const chat = useChatStore.getState()
    if (chat.busy) {
      chat.pushSystem('Cannot switch sessions while running (press Esc to interrupt)', 'error')
      return
    }
    const sessions = listSessions(this.config.sessionsDir)
    if (sessions.length === 0) {
      chat.pushSystem('No sessions to resume')
      return
    }
    if (!pick) {
      const lines = sessions
        .slice(0, RESUME_LIST_LIMIT)
        .map(
          (s, i) =>
            `  ${i + 1}. ${s.title}  [${formatTime(s.updatedAt)} · ${s.messageCount} msgs · ${s.id.slice(0, 8)}]`,
        )
      chat.pushSystem(
        `Resumable sessions (/resume <index|id>):\n${lines.join('\n')}${sessions.length > RESUME_LIST_LIMIT ? `\n  ⋯ ${sessions.length} total` : ''}`,
      )
      return
    }
    const target =
      sessions.find((s) => s.id === pick || s.id.startsWith(pick!)) ??
      (/^\d+$/.test(pick) ? sessions[Number(pick) - 1] : undefined)
    if (!target) {
      chat.pushSystem(`Session not found: ${pick}`, 'error')
      return
    }
    this.switchToSession(target, { notice: `Resumed session: ${target.title}` })
  }

  /** 切会话（/resume 或 bootstrap）：load → 镜像 → store 重挂载 + 快照 */
  private switchToSession(meta: SessionMeta, opts: { notice?: string } = {}): void {
    const loaded = loadSession(this.config.sessionsDir, meta.id)
    if (!loaded) {
      useChatStore.getState().pushSystem(`Session file corrupted or missing: ${meta.id}`, 'error')
      return
    }
    this.sessionId = loaded.meta.id
    this.messages = loaded.messages
    const chat = useChatStore.getState()
    chat.setSessionMeta({ title: loaded.meta.title })
    chat.hydrateBlocks(blocksFromLlmMessages(loaded.messages, chat.tools))
    this.updateContextStats(loaded.messages)
    if (opts.notice) chat.pushSystem(opts.notice)
    log.info(
      { sessionId: loaded.meta.id, messages: loaded.messages.length, event: 'controller.resume' },
      'session resumed',
    )
  }

  private startNewSession(title?: string): void {
    const meta = newSessionMeta(this.config.workspaceRoot, title)
    this.sessionId = meta.id
    this.messages = []
    this.actionQueue.clear()
    const chat = useChatStore.getState()
    chat.setSessionMeta({ title: title || 'New session' })
    this.updateContextStats([])
  }
}
