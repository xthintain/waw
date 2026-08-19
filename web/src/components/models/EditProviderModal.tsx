import { useState } from 'react'
import type { LlmProviderEntry } from '@waw/shared-types'
import { ActionRow, Field, inputClass, Modal } from './ModelHubUi'

export function EditProviderModal({
  provider,
  busy,
  onClose,
  onSave,
}: {
  provider: LlmProviderEntry
  busy: boolean
  onClose: () => void
  onSave: (body: {
    name?: string
    baseUrl?: string
    apiKey?: string
    temperature?: number
    dsmlCompat?: boolean
  }) => Promise<boolean>
}) {
  const [name, setName] = useState(provider.name)
  const [baseUrl, setBaseUrl] = useState(provider.baseUrl)
  const [apiKey, setApiKey] = useState('')
  const [dsmlCompat, setDsmlCompat] = useState(Boolean(provider.dsmlCompat))

  return (
    <Modal
      title={`编辑 · ${provider.name}`}
      size="md"
      onClose={onClose}
      footer={
        <ActionRow
          busy={busy}
          confirmLabel="保存"
          onConfirm={() =>
            onSave({
              name: name.trim(),
              baseUrl: baseUrl.trim(),
              apiKey: apiKey.trim() || undefined,
              dsmlCompat,
            })
          }
          onCancel={onClose}
        />
      }
    >
      <div className="mt-2 grid gap-5">
        <Field label="显示名称">
          <input value={name} onChange={(e) => setName(e.target.value)} className={inputClass} />
        </Field>
        <Field label="Base URL">
          <input
            value={baseUrl}
            onChange={(e) => setBaseUrl(e.target.value)}
            className={inputClass + ' font-mono text-[13px]'}
          />
        </Field>
        <Field
          label="API Key"
          hint={
            provider.apiKeyMasked
              ? `当前 ${provider.apiKeyMasked}，留空则不修改`
              : '可选；不需要鉴权时可留空'
          }
        >
          <input
            type="password"
            autoComplete="off"
            placeholder="留空则不修改"
            value={apiKey}
            onChange={(e) => setApiKey(e.target.value)}
            className={inputClass}
          />
        </Field>
        <label className="flex cursor-pointer items-start gap-2 text-sm text-[var(--color-ink)]">
          <input
            type="checkbox"
            className="mt-1"
            checked={dsmlCompat}
            onChange={(e) => setDsmlCompat(e.target.checked)}
          />
          <span>
            <span className="font-medium">DSML 兼容</span>
            <span className="mt-0.5 block text-xs text-[var(--color-ink-muted)]">
              仅勾选后启用：编码侧改写 tool_result；解析侧把正文 DSML
              收成真实工具调用。未勾选不转写、不自动开启。
            </span>
          </span>
        </label>
        <p className="text-xs text-[var(--color-ink-muted)]">
          thinking 开启：temperature=1、top_p=0.95（Claude extended thinking 除外）。thinking
          关闭：temperature 0–0.2，避免上游落到 1.0。
        </p>
      </div>
    </Modal>
  )
}
