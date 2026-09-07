// 运行控制器：composition（进程内 agent 内核）↔ chat-store（UI 状态）之间的驱动层。
// 单一职责：转译「用户输入 → run/命令」与「事件 → store」，持会话 id/HITL 桥/中断管道。
// 形态对齐原 session-controller（send/interrupt/respondHitl/shutdown），UI 层零改动。
import { randomUUID } from 'node:crypto'
import { SHELL_HITL_DENY } from '@waw/shared-types'
import type { TuiConfig } from '../config/env.js'
import type { AgentComposition } from '../agent/composition.js'
import type { LlmMessage } from '../agent/llm.js'
import { ActionQueue } from '../agent/action-queue.js'
import type { PendingHitl } from '@waw/shared-types'
import {
  blocksFromLlmMessages,
  listSessions,
  loadSession,
  newSessionMeta,
  saveSession,
  type SessionMeta,
} from '../local/history.js'
import { useChatStore } from './chat-store.js'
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
      this.switchToSession(latest, { notice: `已恢复最近会话：${latest.title}（/resume 可切换）` })
    } else {
      this.startNewSession()
      chat.pushSystem('新会话已创建。未找到历史会话。')
    }
    if (!this.composition.llm) {
      chat.pushSystem(
        '⚠ 未配置 LLM apiKey，运行在 stub 演示模式（配置 ~/.waw/tui/config.json 的 llm.apiKey 或环境变量 WAW_LLM_API_KEY）',
        'error',
      )
    }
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
      chat.pushSystem('已加入运行队列（当前 run 结束后自动续跑）')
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

  /** 退出收尾：运行中先中断（落盘已由 onMessagesUpdate 每轮保证） */
  shutdown(): void {
    if (useChatStore.getState().busy) this.interrupt()
    log.info({ event: 'controller.shutdown' }, 'run controller shutdown')
  }

  // -------------------------------------------------------------------------

  private async startRun(input: string): Promise<void> {
    const chat = useChatStore.getState()
    const requestId = randomUUID()
    chat.runStarted(requestId)

    this.abort = new AbortController()
    const { signal } = this.abort
    const sessionId = this.sessionId!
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
        tools: () => this.composition.registry.toOpenAiTools(),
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
    } finally {
      this.abort = null
      this.pendingHitl = null
      this.actionQueue.clear()
      useChatStore.getState().runFinished()
    }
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

  /** 镜像消息 + JSONL 落盘（runner 每轮 notify 调；全量重写，幂等） */
  private persist(messages: LlmMessage[]): void {
    this.messages = messages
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

  // —— 命令 ------------------------------------------------------------------

  private handleCommand(command: ChatCommand): void {
    const chat = useChatStore.getState()
    switch (command.type) {
      case 'new':
        this.startNewSession(command.title)
        chat.pushSystem(command.title ? `新会话：${command.title}` : '新会话已创建')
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
      case 'tools': {
        const tools = this.composition.registry.list()
        const lines = tools.map((t) => `  ${t.name} — ${t.description ?? t.usage ?? ''}`)
        chat.pushSystem(
          `当前可用工具（${tools.length}，插件接口经 ToolRegistry 扩展）：\n${lines.join('\n')}`,
        )
        return
      }
      default:
        chat.pushSystem(`未知命令：/${command.name}（/help 查看可用命令）`)
    }
  }

  private handleResume(pick?: string): void {
    const chat = useChatStore.getState()
    if (chat.busy) {
      chat.pushSystem('运行中不能切换会话（先 Esc 中断）', 'error')
      return
    }
    const sessions = listSessions(this.config.sessionsDir)
    if (sessions.length === 0) {
      chat.pushSystem('没有可恢复的会话')
      return
    }
    if (!pick) {
      const lines = sessions
        .slice(0, RESUME_LIST_LIMIT)
        .map(
          (s, i) =>
            `  ${i + 1}. ${s.title}  [${formatTime(s.updatedAt)} · ${s.messageCount} 条 · ${s.id.slice(0, 8)}]`,
        )
      chat.pushSystem(
        `可恢复会话（/resume <序号|id>）：\n${lines.join('\n')}${sessions.length > RESUME_LIST_LIMIT ? `\n  ⋯ 共 ${sessions.length} 条` : ''}`,
      )
      return
    }
    const target =
      sessions.find((s) => s.id === pick || s.id.startsWith(pick!)) ??
      (/^\d+$/.test(pick) ? sessions[Number(pick) - 1] : undefined)
    if (!target) {
      chat.pushSystem(`找不到会话：${pick}`, 'error')
      return
    }
    this.switchToSession(target, { notice: `已恢复会话：${target.title}` })
  }

  /** 切会话（/resume 或 bootstrap）：load → 镜像 → store 重挂载 + 快照 */
  private switchToSession(meta: SessionMeta, opts: { notice?: string } = {}): void {
    const loaded = loadSession(this.config.sessionsDir, meta.id)
    if (!loaded) {
      useChatStore.getState().pushSystem(`会话文件损坏或缺失：${meta.id}`, 'error')
      return
    }
    this.sessionId = loaded.meta.id
    this.messages = loaded.messages
    const chat = useChatStore.getState()
    chat.setSessionMeta({ title: loaded.meta.title })
    chat.hydrateBlocks(blocksFromLlmMessages(loaded.messages, chat.tools))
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
    chat.setSessionMeta({ title: title || '新会话' })
    if (!title) chat.pushSystem('新会话已创建')
  }
}
