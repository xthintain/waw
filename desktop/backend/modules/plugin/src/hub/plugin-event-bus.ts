// 轻量插件变更广播总线：解耦 PluginHubService（数据变更）与 AgentGateway（WS 广播）。
// 不引入 EventEmitter 依赖，用 setter 注册广播回调，零循环依赖。
// 用法：AgentGateway 启动后调用 setBroadcast(fn)；PluginHubService 在工具状态变更后调用 emitPluginsUpdated()。
import { layerLogger } from '@desktop/shared/logger'

const log = layerLogger('plugin-event-bus', 'plugin', 'basic')

type PluginsUpdatedPayload = {
  /** 便于前端去重/节流的时间戳或自增序号 */
  ts: number
  /** 触发原因，仅审计用 */
  reason?: string
}

let broadcast: ((payload: PluginsUpdatedPayload) => void) | null = null

export function setPluginsUpdatedBroadcast(
  fn: ((payload: PluginsUpdatedPayload) => void) | null,
): void {
  broadcast = fn
  log.debug({ installed: fn != null, event: 'plugin_bus.set_broadcast' }, 'plugin broadcast set')
}

/** 广播「插件/工具集合已变更」，要求前端拉取最新 plugin-hub 列表。幂等、无副作用。 */
export function emitPluginsUpdated(reason?: string): void {
  log.debug(
    { reason, hasBroadcast: broadcast != null, event: 'plugin_bus.emit' },
    'emit plugins updated',
  )
  if (broadcast) {
    try {
      broadcast({ ts: Date.now(), reason })
    } catch {
      // 广播异常不影响主流程
    }
  }
}

export type { PluginsUpdatedPayload }
