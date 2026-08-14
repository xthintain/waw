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
  }) => Promise<boolean>
}) {
  const [name, setName] = useState(provider.name)
  const [baseUrl, setBaseUrl] = useState(provider.baseUrl)
  const [apiKey, setApiKey] = useState('')
  const [temperature, setTemperature] = useState(String(provider.temperature))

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
              temperature: Number.parseFloat(temperature),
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
        <Field label="Temperature">
          <input
            type="number"
            step="0.1"
            min="0"
            max="2"
            value={temperature}
            onChange={(e) => setTemperature(e.target.value)}
            className={inputClass}
          />
        </Field>
      </div>
    </Modal>
  )
}
