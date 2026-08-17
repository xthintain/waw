// 全局 HITL 弹窗：挂载在 App 根（ViewPane 之外），任意页面可见可响应。
// 数据源：ui.store 的 globalHitl（由 App 根订阅 WS 单例写入）。
// 响应：通过全局 WS 单例发送 hitl_response。
import { useEffect, useState } from 'react'
import {
  PLAN_HITL_APPROVE,
  PLAN_HITL_DENY,
  SHELL_HITL_APPROVE,
  SHELL_HITL_DENY,
  WORKSPACE_HITL_APPROVE,
  WORKSPACE_HITL_DENY,
} from '@waw/shared-types'
import { getAgentWs } from '../services/agent-ws'
import { useUiStore } from '../stores/ui.store'
import { PlanApprovalModal } from './chat/PlanApprovalModal'
import { ShellApprovalModal } from './chat/ShellApprovalModal'
import { WorkspaceSwitchModal } from './chat/WorkspaceSwitchModal'
import { PluginDialog } from './plugins/PluginDialog'
import { MarkdownBody } from './MarkdownBody'

/** 通用 prompt 弹窗（kind 非 shell/workspace/plan 时） */
function PromptModal({
  prompt,
  onRespond,
}: {
  prompt: string
  onRespond: (response: string) => void
}) {
  const [value, setValue] = useState('')
  useEffect(() => {
    setValue('')
  }, [prompt])
  return (
    <PluginDialog title="需要确认" onClose={() => onRespond('')}>
      <div className="mb-3">
        <MarkdownBody text={prompt} />
      </div>
      <input
        className="ui-field w-full"
        value={value}
        onChange={(e) => setValue(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && !e.shiftKey) {
            e.preventDefault()
            const v = value.trim()
            if (v) onRespond(v)
          }
        }}
        placeholder="输入回复，回车发送"
        autoFocus
      />
      <div className="mt-4 flex justify-end gap-2">
        <button type="button" className="ui-btn-ghost" onClick={() => onRespond('')}>
          取消
        </button>
        <button
          type="button"
          className="ui-btn-primary"
          disabled={!value.trim()}
          onClick={() => onRespond(value.trim())}
        >
          发送
        </button>
      </div>
    </PluginDialog>
  )
}

export function GlobalHitlModal() {
  const hitl = useUiStore((s) => s.globalHitl)
  const clear = useUiStore((s) => s.clearGlobalHitl)

  const respond = (response: string): void => {
    if (!hitl) return
    getAgentWs().send({ type: 'hitl_response', callId: hitl.callId, response })
    clear()
  }

  if (!hitl) return null

  switch (hitl.kind) {
    case 'shell_approval':
      return <ShellApprovalModal pending={hitl} onRespond={(r) => respond(r)} />
    case 'workspace_switch':
      return <WorkspaceSwitchModal pending={hitl} onRespond={(r) => respond(r)} />
    case 'plan_approval':
      return (
        <PlanApprovalModal
          pending={hitl}
          onRespond={(r) => respond(r)}
          // 唯一 h:=true 使 types 对齐；实际 onRespond 由其内部 decide
        />
      )
    default:
      return <PromptModal prompt={hitl.prompt} onRespond={(r) => respond(r)} />
  }
}

// 导出后置量以保留 SHELL/PLAN/WORKSPACE 语义符号引用（供未来复用/审计）
export const __HITL_CONSTS = {
  SHELL_HITL_APPROVE,
  SHELL_HITL_DENY,
  WORKSPACE_HITL_APPROVE,
  WORKSPACE_HITL_DENY,
  PLAN_HITL_APPROVE,
  PLAN_HITL_DENY,
}
