/**
 * 模型可用性探活调度：
 * - 桌面启动时跑一轮
 * - 之后每 2 小时一轮
 * - 设置页可手动触发
 * 失败模型由后端自动禁用；本地再 refresh snapshot。
 */
import { apiProbeAllModelsChat, type ProbeChatBatchResult } from './api'
import { activateModel, getLlmHub, refreshLlmHubSnapshot } from './store'

const INTERVAL_MS = 2 * 60 * 60 * 1000
const LAST_RUN_KEY = 'waw:desktop:llm-probe-at'

type HealthListener = (busy: boolean, last?: ProbeChatBatchResult | null) => void

const listeners = new Set<HealthListener>()
let busy = false
let lastResult: ProbeChatBatchResult | null = null
let timer: ReturnType<typeof setInterval> | null = null
let started = false

function emit() {
  for (const listener of listeners) listener(busy, lastResult)
}

export function subscribeModelHealth(listener: HealthListener): () => void {
  listeners.add(listener)
  listener(busy, lastResult)
  return () => {
    listeners.delete(listener)
  }
}

export function getModelHealthBusy(): boolean {
  return busy
}

export function getLastProbeResult(): ProbeChatBatchResult | null {
  return lastResult
}

export async function runModelHealthCheck(): Promise<ProbeChatBatchResult | null> {
  if (busy) return lastResult
  busy = true
  emit()
  try {
    const result = await apiProbeAllModelsChat()
    lastResult = result
    try {
      localStorage.setItem(LAST_RUN_KEY, new Date().toISOString())
    } catch {
      // ignore
    }
    await refreshLlmHubSnapshot()
    const hub = getLlmHub()
    const active = hub.models.find((item) => item.id === hub.activeModelId)
    if (active && !active.enabled) {
      const next = hub.models.find((item) => item.enabled)
      if (next) await activateModel(next.id)
    }
    return result
  } catch {
    lastResult = null
    return null
  } finally {
    busy = false
    emit()
  }
}

/** 启动调度：立即检查 + 每 2h */
export function startModelHealthScheduler(): void {
  if (started) return
  started = true
  void runModelHealthCheck()
  timer = setInterval(() => {
    void runModelHealthCheck()
  }, INTERVAL_MS)
}

export function stopModelHealthScheduler(): void {
  if (timer) clearInterval(timer)
  timer = null
  started = false
}
