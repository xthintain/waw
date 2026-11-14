// stdin-server：web-agent 无容器子进程入口（vscode 桌面 agent 集成用）。
//
// 背景：物理迁移 NestJS 容器进 vscode 四墙（reflect-metadata/Prisma 原生引擎/分层/
// node 模块 import 禁）不可行，故 vscode 侧 spawn 本进程、经 stdio JSON-RPC 驱动
// web-agent 的 AgentRunner —— 与「web-agent 服务保子进程自包含 + 桥接」方案一致。
//
// 本文件刻意不引导 Nest / 不连 DB / 不开 HTTP：只做 AgentRunner 的最小可用组成：
//   -       LLM：StubLlm（无 LLM_API_KEY 时的默认实现，能模拟 echo 工具循环）
//             —— 将来接真实模型时，把 `new StubLlm()` 换成本地 LlmHubService 组成即可，
//                见 services/agent-service/src/business/llm-provider.ts 的 LlmProvider 契约
//   -      工具：ToolRegistry + registerBuiltinTools()（echo/calc/datetime/http/websearch/
//                mem 知识图谱 + 无 settings 分支的默认 shellExec/browser-use/human-input）
//   -   执行器：ToolExecutor(registry, log)
//   -   运行器：new AgentRunner(llm, executor)
//
// 协议（stdin/stdout，stderr 只放日志）：
//   请求（stdin JSON 行）：
//     { id, method: 'run',  params: { input, requestId, sessionId, userId?, history?, maxRounds?, workspaceRoot? } }
//     { id, method: 'abort', params: { requestId } }
//     { id, method: 'ping',  params: {} }
//     { id, method: 'list_tools', params: {} }
//   响应（stdout JSON 行）：{ id, result? , error? }
//   推送（stdout JSON 行）：{ method: 'event', params: AgentStreamEvent }
//   退出：stdin EOF（写端关闭）即优雅结束；abort 化为中断错误事件后结束本轮不退出。
//
// 断行规约：消息内 JSON 序列化后不换行（JSON.stringify 不产裸换行），log 走 stderr，
// 双方按 '\n' 成帧；若事件正文含换行，由调用方负责转义（当前 AgentStreamEvent
// 的 token / tool_result text 均可能含换行，见转义说明）。

// 必须早于 @waw/logger 求值：stdout 让位给业务帧（JSON-RPC），日志走 stderr。
process.env.LOG_DEST = 'stderr'

// workflow 走 inline 执行：Windows 无 systemd，避免 spawn per-run worker/sandbox。
// 在读取该 env 的模块加载前设置（workflow-runner.service 运行期读 preferInlineWorker）。
process.env.WORKFLOW_INLINE = '1'

import 'reflect-metadata'
import { createInterface } from 'node:readline'
import { randomUUID } from 'node:crypto'
import { AgentRunner } from '../agents/agent-runner'
import { StubLlm } from '../business/stub-llm'
import { ToolRegistry } from '../business/tools/surface/tool-registry'
import { ToolExecutor } from '../business/tools/surface/tool-executor'
import { registerBuiltinTools, registerAgentTools } from '../business/tools'
import { registerWorkflowTools } from '../business/tools/workflow/workflow.tools'
import { registerSubagentTool } from '../business/tools/builtin/subagent.tool'
import { registerPlanTools } from '../business/tools/builtin/plan.tools'
import { registerGoalTools } from '../business/tools/builtin/goal.tools'
import { registerSearchConversationContextTools } from '../business/tools/builtin/search-conversation-context.tool'
import { RunToolSurface } from '../business/tools/surface/run-tool-surface'
import { InMemorySessionStore } from '../business/session-store'
import { InMemoryConversationMemory } from '../business/conversation-memory'
import { WorkspaceSettingsService } from '../business/settings/workspace-settings.service'
import { PluginHubService } from '../business/plugin-hub/plugin-hub.service'
import { WorkflowRunnerService } from '../workflow/runner/workflow-runner.service'
import { WorkflowTemplateService } from '../workflow/templates/workflow-template.service'
import type { AgentStreamEvent } from '@waw/shared-types'
import { layerLogger } from '../shared/logger'
import { createLlmFromEnv } from './llm-from-env'
import { createPolicyShellExecHandler, readShellPolicyFromEnv } from './shell-policy'

const log = layerLogger('stdin-server', 'run', 'basic')

/** 一次性静态组装：进程级 registry/服务幂等，供 ToolExecutor/AgentRunner 查询。 */
// 服务：无 Nest 容器、无 DB —— settings/sessions/memory/pluginHub/templates 均为
// JSON 文件或内存回退(照 tools-bootstrap.ts 装配模板)。
const toolRegistry = new ToolRegistry()
const settings = new WorkspaceSettingsService()
const sessions = new InMemorySessionStore()
const memory = new InMemoryConversationMemory()
const pluginHub = new PluginHubService(toolRegistry)
const templates = new WorkflowTemplateService()
// LLM：宿主(vscode)在 spawn 时以 WAW_LLM_* 注入真实模型配置；有 key 走真实 LLM，
// 无 key 降级 StubLlm(与 LlmHubService 无 profile 降级语义一致)。
const llm = createLlmFromEnv() ?? new StubLlm()
const executor = new ToolExecutor(toolRegistry, layerLogger('cli-exec', 'tool', 'basic'))
/** 单实例：abort 只作用于当前 run（不整体终止进程）。 */
const runner = new AgentRunner(llm, executor)
const workflowRunner = new WorkflowRunnerService(
  runner,
  toolRegistry,
  executor,
  memory,
  sessions,
  pluginHub,
)

// —— 注册顺序(照 tools-bootstrap.ts)：builtin → agent(plugin) → workflow → subagent →
//    search_context。注意 registerBuiltinTools 只有在传 settings/opts.sessions 后才会注册
//    fs::*/workspace::switch/tool-management/envd/session::set_title。
registerBuiltinTools(toolRegistry, settings, undefined, { sessions })
registerGoalTools(toolRegistry, memory)
registerPlanTools(toolRegistry, memory, settings)
registerSearchConversationContextTools(toolRegistry, { sessions, memory })
registerAgentTools(toolRegistry, pluginHub)
registerWorkflowTools(toolRegistry, { runner: workflowRunner, templates, sessions })
registerSubagentTool(toolRegistry, { runner, tools: toolRegistry, pluginHub, settings })

// shell::exec 策略门：vscode 侧在 spawn 时注入 WAW_SHELL_POLICY / WAW_WS_ROOT，
// 这里覆盖 registerBuiltinTools(settings) 注册的默认(带 settings evaluateShellCommand)
// 版本 —— 黑名单拦截 / cwd 落根 / deny。通过后仍走 runShell(超时/中断/截断)。
const shellConfig = readShellPolicyFromEnv()
const shellDef = toolRegistry.list().find((t) => t.name === 'shell::exec')
if (shellDef) {
  toolRegistry.unregister('shell::exec')
  toolRegistry.register(shellDef, createPolicyShellExecHandler(shellConfig))
}
type StdinRequest =
  | {
      id: number
      method: 'run'
      params: {
        input: string
        requestId?: string
        sessionId?: string
        userId?: string
        history?: Parameters<AgentRunner['run']>[0]['history']
        maxRounds?: number
        workspaceRoot?: string
      }
    }
  | { id: number; method: 'abort'; params: { requestId: string } }
  | { id: number; method: 'hitl_response'; params: { callId: string; response: string } }
  | { id: number; method: 'ping'; params: Record<string, never> }
  | { id: number; method: 'list_tools'; params: Record<string, never> }

interface StdinResponse {
  id: number
  result?: unknown
  error?: string
}

function clamp(message: string): string {
  return message.replace(/\n/g, '\\n').replace(/\r/g, '\\r')
}

function encodeEvent(event: unknown): string {
  // 只在 frame 中替换裸换行为转义，避免断行
  const raw = JSON.stringify(event)
  return clamp(raw)
}

let activeController: AbortController | undefined

/**
 * 待决 HITL：callId → { resolve, signal }。run 产出 human_in_the_loop 后，onHtl 在此挂起，
 * 等 vscode 侧 hitl_response 帧（callId + response）解锁；abort（requestId 取消）则拒绝。
 * 单实例：同一时刻至多一个活跃 run，故只保留当前 run 的 mapping。
 */
const pendingHitl = new Map<string, { resolve: (s: string) => void; reject: (e: Error) => void }>()

function resolveRunParams(
  input: string,
  history: NonNullable<Parameters<AgentRunner['run']>[0]['history']> | undefined,
  signal: AbortSignal,
  sessionId: string | undefined,
  userId: string | undefined,
  workspaceRoot: string | undefined,
): Parameters<AgentRunner['run']>[0] {
  const requestId = randomUUID()
  const root = workspaceRoot?.trim() || undefined
  return {
    input,
    requestId,
    sessionId: sessionId || randomUUID(),
    userId: userId || 'local',
    history,
    signal,
    // 会话级工作区根（vscode 首次发送时建好的 worktree）：覆盖全局 workspaceRoot，
    // 使 fs::*/shell::exec 落在会话 worktree 内（thread-level 隔离，与 host 语义一致）。
    sandboxRoot: root,
    writableRoots: root ? [root] : undefined,
    // 把进程内 registry 的 OpenAiTool[] 传给 run 后，StubLlm 看到 misc::echo 才会
    // 走完整工具循环（tool_call → 执行 → tool_result → 回喂）；否则纯文本回复。
    tools: toolRegistry.toOpenAiTools(),
    // 本轮工具广告面：内置始终完整 schema。load_tools / tool-management(disable/enable/list)
    // 依赖它，缺 toolSurface 会直接 isError。
    toolSurface: new RunToolSurface(toolRegistry),
    maxRounds: 4,
    // HITL：runner 产 human_in_the_loop 后挂起，等 vscode 侧 hitl_response 帧解锁。
    onHtl: (req) => {
      const { callId } = req
      return new Promise<string>((resolve, reject) => {
        pendingHitl.set(callId, { resolve, reject })
        // 中断取消：abort 触发 signal 时拒绝，onHtl 调用方按中断事件收尾。
        signal.addEventListener(
          'abort',
          () => {
            if (pendingHitl.has(callId)) {
              pendingHitl.delete(callId)
              reject(new Error('hitl aborted by user'))
            }
          },
          { once: true },
        )
      })
    },
  }
}

function writeResponse(res: StdinResponse): void {
  process.stdout.write(`${JSON.stringify(res)}\n`)
}

function writeEvent(event: AgentStreamEvent): void {
  // 按协议注释包装成 { method: 'event', params }，让进程桥两侧解析统一
  const frame = { method: 'event', params: event }
  process.stdout.write(`${encodeEvent(frame)}\n`)
}

async function handleRun(
  id: number,
  input: string,
  history: Parameters<AgentRunner['run']>[0]['history'],
  sessionId: string | undefined,
  userId: string | undefined,
  workspaceRoot: string | undefined,
): Promise<void> {
  const ctrl = new AbortController()
  activeController = ctrl
  const wid = userId || 'local'
  const sid = sessionId || randomUUID()
  // 稳定 sessionId 落库：否则 workflow::run/fill_run/session::set_title 的
  // sessions.get(wid, sid) 查不到（InMemorySessionStore.create 会自生成 id，忽略入参）。
  await sessions.getOrCreate(wid, sid)
  let eventCount = 0
  try {
    for await (const event of runner.run(
      resolveRunParams(input, history, ctrl.signal, sid, wid, workspaceRoot),
    )) {
      eventCount++
      writeEvent(event)
    }
    writeResponse({ id, result: { status: 'ok', events: eventCount } })
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err)
    writeEvent({ type: 'error', message: msg, requestId: '' } satisfies AgentStreamEvent)
    writeResponse({ id, error: msg })
  } finally {
    if (activeController === ctrl) {
      activeController = undefined
    }
    // run 结束（done/error/interrupted）清空残余待决 HITL，避免挂起 promise 泄漏。
    pendingHitl.clear()
  }
}

function handleAbort(): void {
  activeController?.abort()
}

/** 上报内置工具目录（name/description/category），供 vscode 侧 Plugins 面板展示「内置工具」包。 */
function handleListTools(id: number): void {
  writeResponse({
    id,
    result: {
      ok: true,
      tools: toolRegistry.list().map((t) => ({
        name: t.name,
        description: t.description,
        category: t.category,
      })),
    },
  })
}

async function main(): Promise<void> {
  const rl = createInterface({ input: process.stdin, crlfDelay: Infinity })
  rl.on('line', (line) => {
    const trimmed = line.trim()
    if (!trimmed) {
      return
    }
    let req: StdinRequest
    try {
      req = JSON.parse(trimmed) as StdinRequest
    } catch {
      log.warn({ event: 'stdin.bad_frame' }, 'bad JSON on stdin')
      return
    }
    const method = req.method
    if (method === 'run') {
      // userId 由 vscode 侧 GitHub 登录账号派生（用户隔离），缺省回退本地 'local'；
      // sessionId 由 vscode 传入(chat.toString())，缺省回退随机。
      void handleRun(
        req.id,
        req.params.input,
        req.params.history,
        req.params.sessionId,
        req.params.userId,
        req.params.workspaceRoot,
      )
    } else if (method === 'abort') {
      handleAbort()
    } else if (method === 'hitl_response') {
      const { callId, response } = req.params as { callId: string; response: string }
      const entry = pendingHitl.get(callId)
      if (entry) {
        pendingHitl.delete(callId)
        entry.resolve(response)
      } else {
        writeResponse({ id: req.id, error: `no pending hitl for callId ${callId}` })
      }
    } else if (method === 'ping') {
      writeResponse({ id: req.id, result: 'pong' })
    } else if (method === 'list_tools') {
      handleListTools(req.id)
    } else {
      const id = (req as { id: number }).id
      writeResponse({ id, error: `unknown method: ${String(method)}` })
    }
  })

  // stdin 写端关闭（vscode 侧 dispose / 崩溃）即退出
  rl.on('close', () => {
    process.exit(0)
  })
}

void main()
