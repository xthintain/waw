/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// web-agent 子进程桥：spawn services/agent-service/src/cli/stdin-server 的编译产物，
// 经 stdio JSON-RPC 驱动 web-agent 的 AgentRunner。与 web-agent 侧进程协议一一对应：
//   请求 { id, method: 'run'|'abort'|'hitl_response'|'ping'|'list_tools', params }
//   响应 { id, result?, error? }
//   推送 { method: 'event', params: WebAgentChildEvent }
// stdout 只承载 JSON 帧；pino 日志走了进程内 LOG_DEST=stderr。
//
// 生命周期：构造时惰性 spawn（首个 run 才拉起）；dispose() 关闭 stdin、杀进程
// （Windows 上仍有 run 进行时改为先整树强杀，见 dispose）。
// run() 期间再次 run 视为并发重入——当前约定在【子进程侧】用单个 AbortController
// 保证同一时刻只有一个活跃 run（后 run 会先 abort 前 run）。见 stdin-server 注释。
import { execFile, spawn, type ChildProcessWithoutNullStreams } from 'child_process'
import { createInterface } from 'readline'
import { Disposable } from '../../../base/common/lifecycle.js'
import { Emitter, type Event } from '../../../base/common/event.js'
import { isWindows } from '../../../base/common/platform.js'
import { removeAnsiEscapeCodes } from '../../../base/common/strings.js'

/**
 * web-agent 子进程产出的流式事件。复刻自 @waw/shared-types 的 AgentStreamEvent 子集
 * （vscode 侧无该包运行时依赖，只取接口线消费的最小形状）。
 */
export type WebAgentChildEvent =
  | { type: 'token'; text: string; requestId: string }
  | { type: 'thinking'; text: string; requestId: string }
  | { type: 'tool_call'; tool: string; args: unknown; callId: string; requestId: string }
  | { type: 'tool_result'; callId: string; result: unknown; requestId: string }
  | { type: 'human_in_the_loop'; prompt: string; callId: string; requestId: string; kind: string }
  | { type: 'done'; requestId: string }
  | { type: 'error'; message: string; requestId: string }
  | { type: 'interrupted'; requestId: string; sessionId: string; reason: string }

/**
 * 子进程 JSON-RPC 请求（vscode 侧定义，字段与 stdin-server 的 StdinRequest 对应）。
 */
interface ChildRequest {
  readonly id: number
  readonly method: 'run' | 'abort' | 'hitl_response' | 'ping' | 'list_tools'
  readonly params: Record<string, unknown>
}

/** 子进程上报的内置工具目录项（复刻 @waw/shared-types 的 ToolDefinition 子集）。 */
export interface WebAgentToolInfo {
  readonly name: string
  readonly description?: string
  readonly category?: string
}

export interface WebAgentProcessOptions {
  readonly command: string
  readonly args?: readonly string[]
  /** 子进程 cwd；未给则继承 vscode 进程 cwd。 */
  readonly cwd?: string
  readonly env?: NodeJS.ProcessEnv
  readonly log?: (message: string) => void
  /**
   * 空闲回收时长（毫秒）：超过该时长没有任何 run/send 活动时优雅关闭子进程
   * （stdin EOF → 子进程自退），下次 send 经 ensureChild 重新拉起。默认 5 分钟；
   * 传 0 或负数禁用自动回收。
   */
  readonly idleTimeoutMs?: number
  /** 子进程 spawn 工厂（测试注入 fake child 用），默认 child_process.spawn。 */
  readonly spawnFn?: typeof spawn
  /** 平台判定覆盖（测试注入用），默认 base/common/platform 的 isWindows。 */
  readonly platformIsWindows?: boolean
  /** 整树终止实现（测试注入用），默认 {@link killChildTree}。 */
  readonly killTreeFn?: typeof killChildTree
}

export interface WebAgentRunOptions {
  readonly input: string
  readonly requestId?: string
  readonly sessionId?: string
  /** 用户隔离标识（GitHub accountName 派生），子进程据此隔离会话。 */
  readonly userId?: string
  /** 会话历史（LlmMessage[]），未给则新开空历史。 */
  readonly history?: unknown[]
  readonly maxRounds?: number
  /** 会话工作区根（vscode host 首轮发送时解析出的 worktree），子进程据此把 fs 与 shell 工具落在会话根内。 */
  readonly workspaceRoot?: string
}

const STDIN_SERVER_JS = 'services/agent-service/dist/cli/stdin-server.js'

/** 默认空闲回收时长（5 分钟），与 renderer 侧 `chat.agentHost.idleShutdownMinutes` 默认一致。 */
const DEFAULT_IDLE_TIMEOUT_MS = 5 * 60_000
/** 优雅退出（stdin EOF）后的兜底强杀延迟。 */
const IDLE_KILL_FALLBACK_MS = 2_000
/** dispose 关闭 stdin 后留给 stdin-server 清理的时长，超时才强杀。 */
const DISPOSE_KILL_GRACE_MS = 1_000

/** taskkill 参数：按父子关系整树结束（/T）且强制（/F）——windowsHide 进程没有可用的优雅信号。 */
export function windowsTaskkillArgs(pid: number): string[] {
  return ['/PID', String(pid), '/T', '/F']
}

/** taskkill 执行器（测试注入用），签名与 execFile 的回调形式一致。 */
export type ExecTaskkill = (
  file: string,
  args: readonly string[],
  options: { readonly windowsHide: boolean },
  callback: (error: Error | null) => void,
) => void

export interface KillChildTreeDeps {
  /** 平台判定覆盖（测试注入用），默认 base/common/platform 的 isWindows。 */
  readonly platformIsWindows?: boolean
  /** taskkill 执行器（测试注入用），默认 child_process.execFile。 */
  readonly execFile?: ExecTaskkill
}

const defaultExecTaskkill: ExecTaskkill = (file, args, options, callback) => {
  execFile(file, args, options, (error) => callback(error ?? null))
}

/**
 * 结束子进程及其整棵子树。Windows 上 Node 的 kill 只是 TerminateProcess 直属进程，
 * stdin-server 拉起的 pwsh/worker 会成孤儿并继续写工作区，所以 win32 用 taskkill /T /F
 * 按父子关系整树结束（与 services/agent-service/src/shared/run-shell.ts 同策略）；
 * taskkill 失败（已退出/无权限）再退回单进程 kill。`windowsHide` 避免 GUI 主进程
 * 弹出 console 窗口（同 spawn-workflow-worker 的做法）。
 */
export function killChildTree(
  child: Pick<ChildProcessWithoutNullStreams, 'pid' | 'kill'>,
  signal: NodeJS.Signals,
  deps: KillChildTreeDeps = {},
): void {
  const windows = deps.platformIsWindows ?? isWindows
  if (windows && typeof child.pid === 'number') {
    const exec = deps.execFile ?? defaultExecTaskkill
    exec('taskkill.exe', windowsTaskkillArgs(child.pid), { windowsHide: true }, (err) => {
      if (err) {
        try {
          child.kill(signal)
        } catch {
          // 子进程已经退出
        }
      }
    })
    return
  }
  child.kill(signal)
}

export class WebAgentProcess extends Disposable {
  private readonly _onDidEvent = this._register(new Emitter<WebAgentChildEvent>())
  /** 子进程产出的 web-agent 流式事件。 */
  readonly onDidEvent: Event<WebAgentChildEvent> = this._onDidEvent.event

  private readonly _onDidExit = this._register(
    new Emitter<{ code: number | null; signal: NodeJS.Signals | null }>(),
  )
  readonly onDidExit: Event<{ code: number | null; signal: NodeJS.Signals | null }> =
    this._onDidExit.event

  private readonly _onDidStderrLine = this._register(new Emitter<string>())
  /** 子进程 stderr 逐行（去 ANSI 转义、trimEnd）。调用方（如 webAgent.ts）汇入 vscode 日志。 */
  readonly onDidStderrLine: Event<string> = this._onDidStderrLine.event

  private child: ChildProcessWithoutNullStreams | undefined
  private readonly pending = new Map<
    number,
    { resolve: (result: unknown) => void; reject: (error: Error) => void }
  >()
  private readonly log: (message: string) => void
  private nextId = 1
  /** 正在进行的 run 数（覆盖运行中 turn 与挂起 HITL——run 响应在 done/HITL 之后才回）。 */
  private activeRuns = 0
  private idleTimer: ReturnType<typeof setTimeout> | undefined
  private idleKillTimer: ReturnType<typeof setTimeout> | undefined
  /** dispose 关闭 stdin 后的兜底强杀计时器（子进程自行退出时清掉）。 */
  private disposeKillTimer: ReturnType<typeof setTimeout> | undefined
  private readonly idleTimeoutMs: number

  constructor(private readonly options: WebAgentProcessOptions) {
    super()
    this.log = options.log ?? (() => {})
    this.idleTimeoutMs = options.idleTimeoutMs ?? DEFAULT_IDLE_TIMEOUT_MS
  }

  private ensureChild(): ChildProcessWithoutNullStreams {
    if (this.child) {
      return this.child
    }
    const env = { ...process.env, LOG_DEST: 'stderr', ...this.options.env }
    const spawnFn = this.options.spawnFn ?? spawn
    const child = spawnFn(this.options.command, [...(this.options.args ?? DEFAULT_ARGS)], {
      cwd: this.options.cwd,
      env,
      stdio: ['pipe', 'pipe', 'pipe'],
    })
    this.child = child

    // 子进程结束只结算一次：exit/close/error 三者可能先后到达（spawn 失败在
    // Windows 上只发 'error' + 'close'，没有 'exit'）。
    const settle = (code: number | null, signal: NodeJS.Signals | null, error?: Error): void => {
      if (this.child !== child) {
        return
      }
      this.child = undefined
      // 子进程已退（正常空闲退出或崩溃），空闲相关的定时器全部失效。
      this._clearIdleTimers()
      for (const pending of this.pending.values()) {
        pending.reject(
          error ?? new Error(`web-agent child exited (${code}${signal ? `, ${signal}` : ''})`),
        )
      }
      this.pending.clear()
      this._onDidExit.fire({ code, signal })
    }
    child.on('error', (err) => {
      this.log(`[webAgentProcess] child error: ${err.message}`)
      // spawn ENOENT/EACCES：Node 只发 'error'（随后 'close'），不发 'exit'。
      // 不在这里结算的话，死进程会留在 this.child 上，之后每个请求都永久挂起。
      settle(null, null, err)
    })
    child.on('exit', (code, signal) => settle(code, signal))
    child.on('close', (code, signal) => settle(code, signal))

    const rl = createInterface({ input: child.stdout, crlfDelay: Infinity })
    rl.on('line', (line) => {
      const trimmed = line.trim()
      if (!trimmed) {
        return
      }
      let frame: {
        id?: number
        method?: string
        result?: unknown
        error?: string
        params?: unknown
      }
      try {
        frame = JSON.parse(trimmed) as {
          id?: number
          method?: string
          result?: unknown
          error?: string
          params?: unknown
        }
      } catch {
        this.log(`[webAgentProcess] bad stdout frame: ${trimmed.slice(0, 120)}`)
        return
      }
      if (frame.method === 'event' && frame.params) {
        this._onDidEvent.fire(frame.params as WebAgentChildEvent)
        return
      }
      if (typeof frame.id === 'number') {
        const pending = this.pending.get(frame.id)
        if (pending) {
          this.pending.delete(frame.id)
          if (frame.error) {
            pending.reject(new Error(frame.error))
          } else {
            pending.resolve(frame.result)
          }
        }
      }
    })

    // stderr 逐行转发（供 vscode 日志统一）。pino 行以 \n 结尾，但安 si 流可能被
    // 拆包，所以用残留缓冲拼行：遇到完整行才发，进程退出把残留也刷出。
    let stderrRest: string | undefined
    const onStderrData = (data: Buffer): void => {
      const text = removeAnsiEscapeCodes((stderrRest ?? '') + data.toString())
      stderrRest = undefined
      const lines = text.split(/\r?\n/)
      stderrRest = lines.pop()
      for (const line of lines) {
        const clean = line.trimEnd()
        if (clean) {
          this._onDidStderrLine.fire(clean)
        }
      }
    }
    if (child.stderr) {
      child.stderr.on('data', onStderrData)
      child.on('exit', () => {
        if (stderrRest?.trimEnd()) {
          this._onDidStderrLine.fire(stderrRest.trimEnd())
        }
      })
    }

    // stdout 意外关闭不该留下僵尸 pending；进程退出会触发 pending 全 reject。
    return child
  }

  private send(id: number, method: ChildRequest['method'], params: Record<string, unknown>): void {
    const child = this.ensureChild()
    const frame: ChildRequest = { id, method, params }
    child.stdin.write(`${JSON.stringify(frame)}\n`)
    // 任何一次成功写入都是活动；run 进行中（activeRuns>0）由 run() 的 finally 统一重新武装。
    this._armIdle()
  }

  /**
   * 跑一次 web-agent turn，将流式事件逐帧推到 {@link onDidEvent}，
   * 完成（done）或出错后 resolve 响应帧。
   */
  async run(options: WebAgentRunOptions): Promise<{ events: number }> {
    // 覆盖进行中 turn + 挂起 HITL：run 响应在 done / hitl 之后才回，所以
    // 只要 activeRuns>0 空闲定时器就不该启动。
    this.activeRuns++
    try {
      const id = this.nextId++
      const response = await new Promise<unknown>((resolve, reject) => {
        this.pending.set(id, { resolve, reject })
        // 若子进程中途退出，pending 会被 exit handler 清空（见 ensureChild）。
        this.send(id, 'run', {
          input: options.input,
          ...(options.requestId ? { requestId: options.requestId } : {}),
          ...(options.sessionId ? { sessionId: options.sessionId } : {}),
          ...(options.userId ? { userId: options.userId } : {}),
          ...(options.history ? { history: options.history } : {}),
          ...(options.maxRounds ? { maxRounds: options.maxRounds } : {}),
          ...(options.workspaceRoot ? { workspaceRoot: options.workspaceRoot } : {}),
        } satisfies Record<string, unknown>)
      })
      return (response ?? {}) as { events: number }
    } finally {
      this.activeRuns--
      this._armIdle()
    }
  }

  async abort(): Promise<void> {
    if (!this.child) {
      return
    }
    const id = this.nextId++
    // abort 不等待响应（stdin-server 处理 abort 即 abort 当前 run）。
    this.send(id, 'abort', {})
  }

  /** 回复 HITL 审批/提问（callId + response）。fire-and-forget：stdin-server 用它解锁挂起的 onHtl。 */
  hitlResponse(callId: string, response: string): void {
    if (!this.child) {
      return
    }
    const id = this.nextId++
    // 不等待响应：stdin-server 处理 hitl_response 即 resolve 对应 pendingHitl。
    this.send(id, 'hitl_response', { callId, response })
  }

  async ping(): Promise<boolean> {
    if (!this.child) {
      return false
    }
    const id = this.nextId++
    try {
      const result = await new Promise<unknown>((resolve, reject) => {
        this.pending.set(id, { resolve, reject })
        // send 抛错（child 已死）会经 exit handler 清空 pending；这里 resolve 兜底，
        // 若 send 抛错则外层 catch 收尾，返回 false。
        try {
          this.send(id, 'ping', {})
        } catch {
          this.pending.delete(id)
          resolve(undefined)
        }
      })
      return result === 'pong'
    } catch {
      return false
    }
  }

  /** 向子进程拉取内置工具目录（name/description/category）。子进程未拉起则惰性拉起（send 内 ensureChild）。 */
  async listTools(): Promise<readonly WebAgentToolInfo[]> {
    const id = this.nextId++
    try {
      const result = await new Promise<unknown>((resolve, reject) => {
        this.pending.set(id, { resolve, reject })
        try {
          this.send(id, 'list_tools', {})
        } catch (err) {
          this.pending.delete(id)
          reject(err)
        }
      })
      const payload = (result ?? {}) as { ok?: boolean; tools?: readonly WebAgentToolInfo[] }
      return payload.ok ? (payload.tools ?? []) : []
    } catch {
      return []
    }
  }

  /**
   * 重新武装空闲回收计时器。idleTimeoutMs<=0（回收被禁用）、有 run 进行中、
   * 或子进程不存在（未拉起/已退出）时不动。
   */
  private _armIdle(): void {
    if (this._store.isDisposed || this.idleTimeoutMs <= 0 || this.activeRuns > 0 || !this.child) {
      return
    }
    if (this.idleTimer) {
      clearTimeout(this.idleTimer)
    }
    this.idleTimer = setTimeout(() => this._stopChildIdle(), this.idleTimeoutMs)
  }

  /** 结束子进程整棵树（生产实现见 {@link killChildTree}；测试可经 options.killTreeFn 注入）。 */
  private _killTree(child: ChildProcessWithoutNullStreams, signal: NodeJS.Signals): void {
    ;(this.options.killTreeFn ?? killChildTree)(child, signal)
  }

  /** 空闲到点：优雅关闭子进程（stdin EOF → stdin-server 自退），2s 未退兜底 SIGKILL。 */
  private _stopChildIdle(): void {
    this.idleTimer = undefined
    const child = this.child
    if (this._store.isDisposed || this.activeRuns > 0 || !child) {
      return
    }
    this.log('[webAgentProcess] idle: closing web-agent child stdin')
    // stdin-server 侧约定 rl.on('close') → process.exit(0)（stdin-server.ts）。
    child.stdin.end()
    this.idleKillTimer = setTimeout(() => {
      this.idleKillTimer = undefined
      if (this.child === child) {
        this.log('[webAgentProcess] idle: child did not exit in time, killing')
        this._killTree(child, 'SIGKILL')
      }
    }, IDLE_KILL_FALLBACK_MS)
  }

  private _clearIdleTimers(): void {
    if (this.idleTimer) {
      clearTimeout(this.idleTimer)
      this.idleTimer = undefined
    }
    if (this.idleKillTimer) {
      clearTimeout(this.idleKillTimer)
      this.idleKillTimer = undefined
    }
    if (this.disposeKillTimer) {
      clearTimeout(this.disposeKillTimer)
      this.disposeKillTimer = undefined
    }
  }

  override dispose(): void {
    if (this._store.isDisposed) {
      return
    }
    this._clearIdleTimers()
    const child = this.child
    if (child) {
      if ((this.options.platformIsWindows ?? isWindows) && this.activeRuns > 0) {
        // 有 run 在跑时不能先关 stdin：stdin-server 的 rl.on('close') 直接
        // process.exit(0)，不清理自己拉起的 pwsh/MCP 子进程；而 taskkill /T 只能在
        // 根进程还活着时枚举子树（根进程一死就只剩孤儿）。故先整树强杀。
        this.log('[webAgentProcess] dispose: active run, tree-killing web-agent child')
        this._killTree(child, 'SIGKILL')
      } else {
        // 无 run 进行中（非 Windows 一律走这里）：先关 stdin 让 stdin-server 自己退出，
        // 留一点时间；超时才整树强杀——Windows 上 kill 不级联，孙进程会成孤儿。
        this.log('[webAgentProcess] dispose: closing web-agent child stdin')
        child.stdin.end()
        this.disposeKillTimer = setTimeout(() => {
          this.disposeKillTimer = undefined
          if (this.child === child) {
            this.log('[webAgentProcess] dispose: child did not exit in time, killing')
            this._killTree(child, 'SIGKILL')
          }
        }, DISPOSE_KILL_GRACE_MS)
      }
      // child 'exit' handler（settle）会清 pending、清计时器并 fire onDidExit。
    }
    super.dispose()
  }
}

const DEFAULT_ARGS = [STDIN_SERVER_JS]
