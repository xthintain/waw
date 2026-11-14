import { useState } from 'react'
import type { LlmModelEntry, LlmReasoningEffort, UpdateLlmModelRequest } from '@waw/shared-types'
import { ActionRow, Field, inputClass, Modal, selectClass } from './ModelHubUi'
import { REASONING_OPTIONS } from '../../lib/chat-llm-options'

export function ModelConfigModal({
  model,
  busy,
  onClose,
  onSave,
}: {
  model: LlmModelEntry
  busy: boolean
  onClose: () => void
  onSave: (body: UpdateLlmModelRequest) => Promise<boolean>
}) {
  const [label, setLabel] = useState(model.label ?? '')
  const [contextTokens, setContextTokens] = useState(
    model.contextTokens != null ? String(model.contextTokens) : '',
  )
  const [compressThreshold, setCompressThreshold] = useState(
    model.compressThresholdTokens != null ? String(model.compressThresholdTokens) : '',
  )
  const [defaultReasoning, setDefaultReasoning] = useState<LlmReasoningEffort>(
    model.defaultReasoningEffort ?? 'off',
  )
  const [supported, setSupported] = useState<LlmReasoningEffort[]>(
    model.supportedReasoningEfforts?.length ? [...model.supportedReasoningEfforts] : ['off'],
  )

  function toggleReasoning(effort: LlmReasoningEffort): void {
    setSupported((prev) => {
      if (prev.includes(effort)) {
        const next = prev.filter((e) => e !== effort)
        return next.length ? next : ['off']
      }
      return [...prev, effort]
    })
  }

  function buildBody(): UpdateLlmModelRequest {
    const body: UpdateLlmModelRequest = {}
    const trimmedLabel = label.trim()
    if (trimmedLabel !== (model.label ?? '')) body.label = trimmedLabel || undefined
    const ctx = contextTokens.trim()
    if (ctx) {
      const n = Number.parseInt(ctx, 10)
      if (Number.isFinite(n) && n > 0) body.contextTokens = n
    }
    const comp = compressThreshold.trim()
    if (comp) {
      const n = Number.parseInt(comp, 10)
      if (Number.isFinite(n) && n > 0) body.compressThresholdTokens = n
    }
    if (defaultReasoning !== model.defaultReasoningEffort) {
      body.defaultReasoningEffort = defaultReasoning
    }
    const prevSupported = model.supportedReasoningEfforts ?? ['off']
    const supportedChanged =
      supported.length !== prevSupported.length || supported.some((e) => !prevSupported.includes(e))
    if (supportedChanged) body.supportedReasoningEfforts = supported
    return body
  }

  return (
    <Modal
      title={`模型配置 · ${model.modelId}`}
      subtitle="以下字段均为可选；留空表示不修改，保存后仅更新已填写的项"
      size="md"
      onClose={onClose}
      footer={
        <ActionRow
          busy={busy}
          confirmLabel="保存"
          onConfirm={() => onSave(buildBody())}
          onCancel={onClose}
        />
      }
    >
      <div className="mt-2 grid gap-5">
        <Field label="显示名称" hint="可选，用于在列表中区分同名模型">
          <input
            value={label}
            onChange={(e) => setLabel(e.target.value)}
            placeholder={model.modelId}
            className={inputClass}
          />
        </Field>
        <div className="grid gap-5 sm:grid-cols-2">
          <Field label="上下文窗口 (tokens)" hint="留空不修改">
            <input
              type="number"
              min={1024}
              step={1024}
              value={contextTokens}
              onChange={(e) => setContextTokens(e.target.value)}
              placeholder={model.contextTokens ? String(model.contextTokens) : '128000'}
              className={inputClass + ' font-mono'}
            />
          </Field>
          <Field label="自动压缩阈值 (tokens)" hint="超过此估算 tokens 时触发压缩；留空不修改">
            <input
              type="number"
              min={1024}
              step={1024}
              value={compressThreshold}
              onChange={(e) => setCompressThreshold(e.target.value)}
              placeholder={
                model.compressThresholdTokens ? String(model.compressThresholdTokens) : '100000'
              }
              className={inputClass + ' font-mono'}
            />
          </Field>
        </div>
        <Field label="默认推理强度">
          <select
            value={defaultReasoning}
            onChange={(e) => setDefaultReasoning(e.target.value as LlmReasoningEffort)}
            className={selectClass}
          >
            {REASONING_OPTIONS.map((o) => (
              <option key={o.value} value={o.value}>
                {o.label} ({o.value})
              </option>
            ))}
          </select>
        </Field>
        <Field label="支持的推理档位" hint="上游不支持时会忽略">
          <div className="flex flex-wrap gap-3">
            {REASONING_OPTIONS.map((o) => (
              <label
                key={o.value}
                className="inline-flex items-center gap-1.5 text-sm text-gray-700"
              >
                <input
                  type="checkbox"
                  checked={supported.includes(o.value)}
                  onChange={() => toggleReasoning(o.value)}
                />
                {o.label}
              </label>
            ))}
          </div>
        </Field>
      </div>
    </Modal>
  )
}
