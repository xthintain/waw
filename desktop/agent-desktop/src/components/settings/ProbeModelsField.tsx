import { useState } from 'react'
import { tuiProbeModels } from '../../agent/tui-host-api'
import type { AuthStrategy, WireFormat } from '../../llm/types'

export function ProbeModelsField({
  baseUrl,
  apiKey,
  wireFormat,
  authStrategy,
  modelId,
  onModelId,
  extraIds,
  onExtraIds,
}: {
  baseUrl: string
  apiKey: string
  wireFormat: WireFormat
  authStrategy: AuthStrategy
  modelId: string
  onModelId: (value: string) => void
  extraIds: string[]
  onExtraIds: (ids: string[]) => void
}) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [ids, setIds] = useState<string[] | null>(null)

  const picked = new Set([modelId.trim(), ...extraIds].filter(Boolean))

  const fetchModels = () => {
    const url = baseUrl.trim()
    if (!url) {
      setError('先填写 Base URL')
      return
    }
    setBusy(true)
    setError('')
    void tuiProbeModels({
      baseUrl: url,
      apiKey,
      wireFormat,
      authStrategy,
    }).then((result) => {
      setBusy(false)
      if (!result.ok) {
        setIds([])
        setError(result.error ?? '拉取失败')
        return
      }
      setIds(result.models.map((item) => item.id))
      if (result.models.length === 0) {
        setError(
          apiKey.trim()
            ? '上游返回空列表'
            : '上游返回空列表。本地代理在未带 API Key 时通常只给空目录，填上 Key 后再获取。',
        )
      }
    })
  }

  const toggle = (id: string) => {
    const next = new Set(picked)
    if (next.has(id)) next.delete(id)
    else next.add(id)
    const list = [...next]
    onModelId(list[0] ?? '')
    onExtraIds(list.slice(1))
  }

  return (
    <div className="probe-models-field">
      <div className="models-box-head">
        <strong>模型</strong>
        <button type="button" className="btn ghost" disabled={busy} onClick={fetchModels}>
          {busy ? '获取中…' : '获取模型'}
        </button>
      </div>
      <input
        className="theme-field wide"
        value={modelId}
        placeholder="手动填写，或从下面勾选"
        onChange={(event) => onModelId(event.target.value)}
      />
      {error ? <p className="settings-row-note">{error}</p> : null}
      {ids && ids.length > 0 ? (
        <ul className="remote-models-list">
          {ids.map((id) => {
            const checked = picked.has(id)
            return (
              <li key={id}>
                <label className={checked ? 'remote-model on' : 'remote-model'}>
                  <input type="checkbox" checked={checked} onChange={() => toggle(id)} />
                  <span>{id}</span>
                </label>
              </li>
            )
          })}
        </ul>
      ) : null}
    </div>
  )
}
