import { memo, useMemo } from 'react'
import type { LlmReasoningEffort } from '@waw/shared-types'
import type { ChatModelOption } from '../../lib/chat-llm-options'
import { ProviderIcon } from '../models/ProviderIcon'
import { SelectMenu } from '../ui/SelectMenu'

export const ChatModelControls = memo(ChatModelControlsImpl)

// memo：props 引用不变时不重渲染（避免 ChatPage 流式高频重渲染连带刷新模型 UI）
function ChatModelControlsImpl({
  loading,
  loadError,
  options,
  selected,
  selectedModelId,
  reasoningEffort,
  reasoningOptions,
  onModelChange,
  onReasoningChange,
  onRetry,
  disabled,
}: {
  loading: boolean
  loadError?: string | null
  options: ChatModelOption[]
  selected?: ChatModelOption
  selectedModelId: string
  reasoningEffort: LlmReasoningEffort
  reasoningOptions: { value: LlmReasoningEffort; label: string }[]
  onModelChange: (id: string) => void
  onReasoningChange: (effort: LlmReasoningEffort) => void
  onRetry?: () => void
  disabled?: boolean
}) {
  const menuOptions = useMemo(
    () =>
      options.map((o) => ({
        value: o.model.id,
        label: o.model.label || o.model.modelId,
        description: o.model.label ? o.model.modelId : undefined,
        group: o.provider.name,
        icon: (
          <ProviderIcon
            name={o.provider.name}
            icon={o.preset?.icon}
            iconColor={o.preset?.iconColor}
            size={20}
          />
        ),
      })),
    [options],
  )

  return (
    <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2">
      <div className="flex min-w-[11rem] flex-1 items-center gap-2 text-xs">
        <span className="shrink-0 text-[var(--color-ink-muted)]">模型</span>
        <SelectMenu
          aria-label="选择模型"
          className="min-w-0 flex-1"
          value={selectedModelId}
          disabled={disabled || loading || options.length === 0}
          placeholder={loading ? '加载中…' : '未配置模型'}
          options={menuOptions}
          onChange={onModelChange}
          leading={
            selected ? (
              <ProviderIcon
                name={selected.provider.name}
                icon={selected.preset?.icon}
                iconColor={selected.preset?.iconColor}
                size={18}
              />
            ) : undefined
          }
        />
      </div>

      {loadError ? (
        <div className="flex items-center gap-2 text-xs text-red-600">
          <span className="max-w-[14rem] truncate" title={loadError}>
            模型列表加载失败
          </span>
          {onRetry ? (
            <button type="button" className="ui-btn-danger" onClick={onRetry}>
              重试
            </button>
          ) : null}
        </div>
      ) : null}

      <div className="flex items-center gap-2">
        <span className="text-sm text-[var(--color-ink-muted)]">推理</span>
        <div className="ui-segment">
          {reasoningOptions.map((o) => (
            <button
              key={o.value}
              type="button"
              disabled={disabled}
              data-active={reasoningEffort === o.value}
              onClick={() => onReasoningChange(o.value)}
              className="ui-segment-item disabled:opacity-50"
            >
              {o.label}
            </button>
          ))}
        </div>
      </div>
    </div>
  )
}
