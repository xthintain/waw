/**
 * 一轮工具执行：审批策略解析、只读并发分批、HITL 交互（工具审批与
 * ask_human）、结果块落盘与回喂。runner 主循环只负责在模型轮之间调用它。
 */
import type { AgentEvent } from '../feed/events.js'
import type { CallToolResult, RunParams, StreamBlock } from './types.js'
import { buildToolContext } from './tool-context.js'
import { detectToolApproval, deniedApprovalResult, parseHtlAnswer } from './approval.js'
import { ASK_HUMAN_TOOL, normalizeAskHumanOptions } from './tools/ask-human.js'
import { MISSING_CALL_DESCRIPTION, toolIntent, toolNote } from './tool-note.js'
import { patchDiffOf } from './patch-diff.js'
import { readableModelText } from './text-unescape.js'
import type { ToolApprovalDecision } from './pipelines.js'
import { parseToolPayload, raceWithSignal, type RunnerDeps } from './runner-support.js'
import {
  MAX_CONCURRENT_READ_TOOLS,
  isConcurrentReadOnlyTool,
  partitionToolCalls,
  runWithConcurrency,
} from './tool-batch-scheduler.js'

interface PendingToolCall {
  tool: string
  args: unknown
  callId: string
}

export interface ToolRunStats {
  toolMs: number
  toolCount: number
}

export interface ThinkingBeat {
  thinking?: string
  thinkingMs?: number
}

export interface ToolRoundContext {
  params: RunParams
  runDeps: RunnerDeps
  messages: RunParams['messages']
  blocks: StreamBlock[]
  checkpoint: (force?: boolean) => void
  beat: ThinkingBeat
  stats: ToolRunStats
}

export async function* executeToolRound(
  ctx: ToolRoundContext,
  calls: PendingToolCall[],
): AsyncGenerator<AgentEvent, void> {
  const { params, runDeps, messages, blocks, checkpoint, beat, stats } = ctx

  // Resolve approval policy once per call so read-only calls that can run
  // without human prompts are batched concurrently, while writes, shell,
  // ask_human, and gated calls act as ordered serial barriers.
  const preparedCalls = calls.map((tc) => {
    const intent = toolIntent(tc.args)
    const note = toolNote(tc.tool, tc.args)
    const diffInfo = patchDiffOf(tc.tool, tc.args)
    const definition = runDeps.executor.definitionOf?.(tc.tool)
    const policy: ToolApprovalDecision =
      tc.tool === ASK_HUMAN_TOOL || !intent
        ? 'detect'
        : params.autoApproveTools
          ? 'allow'
          : runDeps.toolApproval
            ? runDeps.toolApproval.run({ tool: tc.tool, args: tc.args, callId: tc.callId })
            : 'detect'
    const parallelSafe =
      tc.tool !== ASK_HUMAN_TOOL &&
      Boolean(intent) &&
      policy !== 'ask' &&
      policy !== 'deny' &&
      isConcurrentReadOnlyTool(tc.tool, definition)
    return { tc, intent, note, diffInfo, policy, parallelSafe }
  })

  const batches = partitionToolCalls(preparedCalls, (entry) => entry.parallelSafe)

  const resolveApproval = async function* (
    tc: (typeof calls)[number],
    raw: CallToolResult,
    policy: ToolApprovalDecision,
    toolCtx: ReturnType<typeof buildToolContext>,
  ): AsyncGenerator<AgentEvent, { result: CallToolResult; hitlMs: number }> {
    let hitlMs = 0
    const approval = detectToolApproval(tc.callId, parseToolPayload(raw))
    const mustConfirm = approval?.confirmOnly === true
    const noConfirmChannel =
      mustConfirm && (policy === 'allow' || runDeps.hitl?.required() === false)
    const skipPrompt =
      approval !== null &&
      !mustConfirm &&
      (policy === 'allow' || (policy === 'detect' && runDeps.hitl?.required() === false))
    const needsPrompt = policy === 'ask' || (approval !== null && !skipPrompt && policy !== 'allow')
    if (policy === 'deny') {
      return {
        result: deniedApprovalResult(approval?.denyText ?? `已按策略拒绝执行工具 ${tc.tool}`),
        hitlMs,
      }
    }
    if (noConfirmChannel) {
      return {
        result: deniedApprovalResult(
          `工具 ${tc.tool} 需要用户确认，但当前没有可用的确认通道（HITL 已关闭或无人值守运行），已取消。`,
        ),
        hitlMs,
      }
    }
    if (skipPrompt) {
      // With the HITL module OFF there is no gate — re-issue with retryCtx.
      const retried = await runDeps.executor.call(tc.tool, tc.args as Record<string, unknown>, {
        ...toolCtx,
        ...(approval?.retryCtx ?? {}),
      })
      return { result: retried, hitlMs }
    }
    if (needsPrompt) {
      const id = approval?.hitl.id ?? `hitl-${tc.callId}`
      const prompt = approval?.hitl.prompt ?? `允许执行工具 ${tc.tool}？`
      const answerPromise = params.onHtl(id, prompt)
      checkpoint(true)
      yield {
        type: 'hitl',
        id,
        callId: tc.callId,
        kind: approval?.hitl.kind ?? 'tool_approval',
        prompt,
        ...(approval?.hitl.shell ? { shell: approval.hitl.shell } : {}),
      }
      const hitlStart = Date.now()
      const answer = await raceWithSignal(answerPromise, params.signal)
      hitlMs += Date.now() - hitlStart
      yield { type: 'hitlDone', id }
      if (parseHtlAnswer(answer)) {
        const retried = await runDeps.executor.call(tc.tool, tc.args as Record<string, unknown>, {
          ...toolCtx,
          ...(approval?.retryCtx ?? {}),
        })
        return { result: retried, hitlMs }
      }
      return {
        result: deniedApprovalResult(approval?.denyText ?? `已拒绝执行工具 ${tc.tool}`),
        hitlMs,
      }
    }
    return { result: raw, hitlMs }
  }

  const emitDoneBlock = function* (
    entry: (typeof preparedCalls)[number],
    result: CallToolResult,
    durationMs: number,
  ): Generator<AgentEvent, void> {
    const out = result.content
      .map((c) => ('text' in c ? c.text : JSON.stringify(c.json)))
      .join('\n')
    const isErr = result.isError === true
    const toolBlock: StreamBlock = {
      kind: 'tool',
      name: entry.tc.tool,
      status: isErr ? 'err' : 'done',
      callId: entry.tc.callId,
      durationMs,
      ...(entry.note ? { note: entry.note } : {}),
      ...(entry.intent ? { intent: entry.intent } : {}),
      output: out,
      ...beat,
      ...entry.diffInfo,
      ...(result.hooks?.length ? { hooks: result.hooks } : {}),
      ...(result.task?.id ? { taskId: result.task.id } : {}),
    }
    blocks.push(toolBlock)
    yield { type: 'block', block: toolBlock }
    messages.push({ role: 'tool', tool_call_id: entry.tc.callId, content: out })
  }

  for (const batch of batches) {
    if (batch.mode === 'parallel') {
      const items = batch.calls.map((entry) => {
        stats.toolCount++
        const runBlock: StreamBlock = {
          kind: 'tool',
          name: entry.tc.tool,
          status: 'run',
          callId: entry.tc.callId,
          ...(entry.note ? { note: entry.note } : {}),
          ...(entry.intent ? { intent: entry.intent } : {}),
          ...beat,
          ...entry.diffInfo,
        }
        const toolCtx = buildToolContext({
          ...(params.sessionId ? { sessionId: params.sessionId } : {}),
          ...(params.origin ? { origin: params.origin } : {}),
          signal: params.signal,
          runWorkspaceRoot: runDeps.workspaceRoot,
          ...(runDeps.surface ? { surface: runDeps.surface } : {}),
          ...(runDeps.onSessionTitle ? { onSessionTitle: runDeps.onSessionTitle } : {}),
        })
        return { entry, runBlock, ctx: toolCtx }
      })
      for (const item of items) {
        blocks.push(item.runBlock)
        yield { type: 'block', block: item.runBlock }
      }

      const batchStart = Date.now()
      const settled = await runWithConcurrency(
        items,
        MAX_CONCURRENT_READ_TOOLS,
        params.signal,
        async (item) => {
          const started = Date.now()
          const raw = await runDeps.executor.call(
            item.entry.tc.tool,
            item.entry.tc.args as Record<string, unknown>,
            item.ctx,
          )
          return { raw, elapsedMs: Math.max(0, Date.now() - started) }
        },
      )
      stats.toolMs += Math.max(0, Date.now() - batchStart)
      if (params.signal.aborted) throw new Error('aborted')

      for (let i = 0; i < items.length; i += 1) {
        const item = items[i]!
        const outcome = settled[i]
        if (!outcome) throw new Error('aborted')
        const approvalStart = Date.now()
        const { result, hitlMs } = yield* resolveApproval(
          item.entry.tc,
          outcome.raw,
          item.entry.policy,
          item.ctx,
        )
        const extraMs = Math.max(0, Date.now() - approvalStart - hitlMs)
        if (extraMs > 0) stats.toolMs += extraMs
        yield* emitDoneBlock(item.entry, result, outcome.elapsedMs + extraMs)
        if (params.signal.aborted) throw new Error('aborted')
      }
      checkpoint()
      continue
    }

    const entry = batch.call
    const { tc, intent, note, diffInfo, policy } = entry
    stats.toolCount++
    if (!intent) {
      const toolBlock: StreamBlock = {
        kind: 'tool',
        name: tc.tool,
        status: 'err',
        callId: tc.callId,
        durationMs: 0,
        ...(note ? { note } : {}),
        ...beat,
        output: MISSING_CALL_DESCRIPTION,
      }
      blocks.push(toolBlock)
      yield { type: 'block', block: toolBlock }
      messages.push({
        role: 'tool',
        tool_call_id: tc.callId,
        content: MISSING_CALL_DESCRIPTION,
      })
      checkpoint()
      continue
    }
    // Announce start so desktop/TUI can show every in-flight tool.
    const runBlock: StreamBlock = {
      kind: 'tool',
      name: tc.tool,
      status: 'run',
      callId: tc.callId,
      ...(note ? { note } : {}),
      intent,
      ...beat,
      ...diffInfo,
    }
    blocks.push(runBlock)
    yield { type: 'block', block: runBlock }

    const toolCtx = buildToolContext({
      ...(params.sessionId ? { sessionId: params.sessionId } : {}),
      ...(params.origin ? { origin: params.origin } : {}),
      signal: params.signal,
      runWorkspaceRoot: runDeps.workspaceRoot,
      ...(runDeps.surface ? { surface: runDeps.surface } : {}),
      ...(runDeps.onSessionTitle ? { onSessionTitle: runDeps.onSessionTitle } : {}),
    })
    let result: CallToolResult
    const toolStart = Date.now()
    let hitlMs = 0

    if (tc.tool === ASK_HUMAN_TOOL) {
      const askArgs = tc.args as Record<string, unknown>
      const q = readableModelText(String(askArgs.prompt ?? askArgs.question ?? ''))
      if (params.autoApproveTools) {
        result = {
          content: [
            {
              type: 'text',
              text: 'this run has no human available: decide yourself and continue without asking',
            },
          ],
        }
      } else if (runDeps.hitl?.required() === false) {
        result = {
          content: [{ type: 'text', text: 'hitl module is off: no human is available to answer' }],
        }
      } else {
        const id = `hitl-${tc.callId}`
        const options = normalizeAskHumanOptions(askArgs.options)
        const answerPromise = params.onHtl(id, q, options.length ? options : undefined)
        checkpoint(true)
        yield {
          type: 'hitl',
          id,
          callId: tc.callId,
          kind: 'ask_human',
          prompt: q,
          ...(options.length ? { options } : {}),
        }
        const hitlStart = Date.now()
        const answer = await raceWithSignal(answerPromise, params.signal)
        hitlMs += Date.now() - hitlStart
        yield { type: 'hitlDone', id }
        result = { content: [{ type: 'text', text: answer }] }
      }
    } else {
      const raw = await runDeps.executor.call(tc.tool, tc.args as Record<string, unknown>, toolCtx)
      const resolved = yield* resolveApproval(tc, raw, policy, toolCtx)
      result = resolved.result
      hitlMs += resolved.hitlMs
    }
    const elapsed = Math.max(0, Date.now() - toolStart - hitlMs)
    stats.toolMs += elapsed

    yield* emitDoneBlock(entry, result, elapsed)
    // Throttle intermediate checkpoints during a multi-tool burst; force
    // after HITL waits and once after the whole turn's tool batch settles.
    checkpoint(hitlMs > 0)
    // The tool process has already been killed. Stop this run before the
    // next tool or the next model turn.
    if (params.signal.aborted) throw new Error('aborted')
  }
}
