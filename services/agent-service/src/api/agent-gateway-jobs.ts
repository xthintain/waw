import { runDirect } from './agent-gateway-control'
import { findActiveRun } from '../business/agent-gateway/delivery'
// 后台唤醒：subagent 与调度器触发的 run。
import { log } from '../business/agent-gateway/shared'
import type { AgentGatewayHost as AgentGateway } from './agent-gateway-context'

export async function handleSubagentWake(
  svc: AgentGateway,
  payload: {
    userId: string
    sessionId: string
    runId: string
    results: Array<{ id: string; ok: boolean; text?: string; error?: string }>
    submittedAt: number
    finishedAt: number
  },
): Promise<void> {
  const { userId, sessionId } = payload
  if (!userId || !sessionId) {
    log.warn({ userId, sessionId }, 'subagent wake: missing userId/sessionId, skipped')
    return
  }
  const okCount = payload.results.filter((r) => r.ok).length
  const failCount = payload.results.length - okCount
  const summary =
    payload.results.length === 0
      ? '后台 subagent 任务无结果'
      : `后台 subagent 任务已完成（${okCount} 成功${failCount > 0 ? `，${failCount} 失败` : ''}）。`
  const wakePrompt = `（后台 subagent 已完成：${okCount} 成功${failCount > 0 ? `，${failCount} 失败` : ''}）请基于子任务结果继续处理。`
  // 子任务结果摘要：并入 LLM 上下文（入队时随消息进入模型；直接续跑时走 systemPrompt 注入）。
  // 均不落 UI 消息列表，前端不展示摘要/指令气泡。
  const summaryForLlm = summary
    ? `[后台子任务结果，仅供模型参考，勿向用户复述本段]\n${summary}`
    : ''
  const live = findActiveRun(svc, userId, sessionId)
  if (live && live.run.actionQueue) {
    // 会话正在运行：入队插队（绝不覆盖、不丢失），等当前 run 轮次消费
    live.run.actionQueue.pushUser(summaryForLlm ? `${wakePrompt}\n\n${summaryForLlm}` : wakePrompt)
    log.info(
      {
        userId,
        sessionId,
        runId: payload.runId,
        event: 'subagent.wake.queued',
        okCount,
        failCount,
      },
      'subagent wake: queued into active run',
    )
    return
  }
  // 无活跃 run：直接起新 run 续跑（经服务端接口直接发送），子任务结果仅注入 LLM、不落 UI 用户气泡
  log.info(
    { userId, sessionId, runId: payload.runId, event: 'subagent.wake.run', okCount, failCount },
    'subagent wake: starting new run',
  )
  await runDirect(svc, userId, sessionId, wakePrompt, { injectOnly: summary })
}

export async function handleSchedulerTick(
  svc: AgentGateway,
  job: {
    id: string
    userId: string
    sessionId: string
    task: string
    runAt: number
    intervalMs?: number
    createdAt: number
  },
): Promise<void> {
  const { userId, sessionId, task } = job
  if (!userId || !sessionId || !task) {
    log.warn({ jobId: job.id, userId, sessionId }, 'scheduler tick: missing fields, skipped')
    return
  }
  const prompt = `（定时任务到点）请执行目标任务：${task}`
  const live = findActiveRun(svc, userId, sessionId)
  if (live && live.run.actionQueue) {
    // 到点该会话已有 run 在跑：入队排队（绝不覆盖、不丢失）
    live.run.actionQueue.pushUser(prompt)
    log.info(
      { userId, sessionId, jobId: job.id, event: 'scheduler.tick.queued' },
      'scheduler tick: queued into active run',
    )
    return
  }
  log.info(
    { userId, sessionId, jobId: job.id, event: 'scheduler.tick.run' },
    'scheduler tick: starting new run',
  )
  // 与 subagent 唤醒一致：目标指令仅注入 LLM、不落 UI 用户气泡（不掩盖对话，只展示主对话苏醒后的回复）
  await runDirect(svc, userId, sessionId, prompt, {
    injectOnly: '定时任务已到点，等待主对话执行目标任务。',
  })
}
