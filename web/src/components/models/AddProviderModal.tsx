import { useMemo, useState } from 'react'
import type {
  InstallLlmProviderRequest,
  LlmProviderPresetDto,
  LlmWireFormat,
} from '@waw/shared-types'
import { ActionRow, Field, inputClass, Modal, selectClass, SegmentTabs } from './ModelHubUi'
import { type AddTab, WIRE_BADGE, WIRE_OPTIONS } from './modelHubConstants'
import { ProviderIcon } from './ProviderIcon'

export function AddProviderModal({
  presets,
  busy,
  onClose,
  onPreset,
  onCustom,
}: {
  presets: LlmProviderPresetDto[]
  busy: boolean
  onClose: () => void
  onPreset: (
    presetId: string,
    apiKey?: string,
    name?: string,
    modelId?: string,
    baseUrl?: string,
    dsmlCompat?: boolean,
  ) => Promise<boolean>
  onCustom: (body: InstallLlmProviderRequest) => Promise<boolean>
}) {
  const [tab, setTab] = useState<AddTab>('preset')
  const [presetQuery, setPresetQuery] = useState('')
  const [selectedPreset, setSelectedPreset] = useState<LlmProviderPresetDto | null>(null)
  const [apiKey, setApiKey] = useState('')
  const [name, setName] = useState('')
  const [modelId, setModelId] = useState('')
  const [presetBaseUrl, setPresetBaseUrl] = useState('')
  const [dsmlCompat, setDsmlCompat] = useState(false)

  const [customName, setCustomName] = useState('')
  const [baseUrl, setBaseUrl] = useState('')
  const [wireFormat, setWireFormat] = useState<LlmWireFormat>('openai_chat')
  const [customKey, setCustomKey] = useState('')
  const [initialModel, setInitialModel] = useState('')

  const filteredPresets = useMemo(() => {
    const q = presetQuery.trim().toLowerCase()
    if (!q) return presets
    return presets.filter(
      (p) =>
        p.name.toLowerCase().includes(q) ||
        p.defaultModel.toLowerCase().includes(q) ||
        p.id.toLowerCase().includes(q),
    )
  }, [presets, presetQuery])

  function pickPreset(p: LlmProviderPresetDto) {
    setSelectedPreset(p)
    setName(p.name)
    setModelId(p.defaultModel === 'default' ? '' : p.defaultModel)
    setApiKey('')
    // 自托管：不预填 localhost，强制用户写真实地址；示例放 placeholder
    setPresetBaseUrl(p.requiresBaseUrl ? '' : p.baseUrl)
  }

  const needsBaseUrl = Boolean(selectedPreset?.requiresBaseUrl)
  const presetReady = Boolean(selectedPreset && (!needsBaseUrl || presetBaseUrl.trim()))
  const customReady = Boolean(customName.trim() && baseUrl.trim())

  return (
    <Modal
      title="添加供应商"
      subtitle={
        tab === 'preset'
          ? '从预设快速接入，或切换到自定义填写连接信息'
          : '手动填写 Base URL 与鉴权方式'
      }
      size="lg"
      onClose={onClose}
      footer={
        tab === 'preset' && selectedPreset ? (
          <ActionRow
            busy={busy}
            disabled={!presetReady}
            confirmLabel="添加供应商"
            onConfirm={() =>
              onPreset(
                selectedPreset.id,
                apiKey.trim() || undefined,
                name.trim() || undefined,
                modelId.trim() || undefined,
                needsBaseUrl ? presetBaseUrl.trim() : presetBaseUrl.trim() || undefined,
                dsmlCompat,
              )
            }
            onCancel={onClose}
          />
        ) : tab === 'custom' ? (
          <ActionRow
            busy={busy}
            disabled={!customReady}
            confirmLabel="添加供应商"
            onConfirm={() =>
              onCustom({
                name: customName.trim(),
                baseUrl: baseUrl.trim(),
                apiKey: customKey.trim() || undefined,
                wireFormat,
                initialModelId: initialModel.trim() || undefined,
                dsmlCompat,
              })
            }
            onCancel={onClose}
          />
        ) : null
      }
    >
      <SegmentTabs
        tabs={[
          { id: 'preset', label: '预设' },
          { id: 'custom', label: '自定义' },
        ]}
        active={tab}
        onChange={(id) => {
          setTab(id as AddTab)
          setSelectedPreset(null)
        }}
      />

      {tab === 'preset' && (
        <div className="mt-6">
          {!selectedPreset ? (
            <div className="space-y-4">
              <div className="relative">
                <span className="pointer-events-none absolute inset-y-0 left-3 flex items-center text-gray-400">
                  ⌕
                </span>
                <input
                  type="search"
                  placeholder="搜索供应商或默认模型"
                  value={presetQuery}
                  onChange={(e) => setPresetQuery(e.target.value)}
                  className={inputClass + ' pl-9'}
                />
              </div>
              <ul className="max-h-[min(420px,50vh)] space-y-2 overflow-y-auto pr-1">
                {filteredPresets.length === 0 ? (
                  <li className="rounded-xl border border-dashed border-gray-200 px-4 py-10 text-center text-sm text-gray-400">
                    没有匹配的预设
                  </li>
                ) : (
                  filteredPresets.map((p) => (
                    <li key={p.id}>
                      <button
                        type="button"
                        className="group flex w-full items-center gap-4 rounded-xl border border-gray-200 bg-white px-4 py-3.5 text-left transition hover:border-gray-300 hover:bg-gray-50/80 hover:shadow-sm"
                        onClick={() => pickPreset(p)}
                      >
                        <ProviderIcon
                          name={p.name}
                          icon={p.icon}
                          iconColor={p.iconColor}
                          size={40}
                        />
                        <div className="min-w-0 flex-1">
                          <div className="font-medium text-gray-900">{p.name}</div>
                          <div className="mt-0.5 truncate font-mono text-xs text-gray-500">
                            {p.defaultModel}
                          </div>
                        </div>
                        <span className="shrink-0 rounded-full bg-gray-100 px-2.5 py-1 text-xs text-gray-600">
                          {WIRE_BADGE[p.wireFormat] ?? p.wireFormat}
                        </span>
                      </button>
                    </li>
                  ))
                )}
              </ul>
            </div>
          ) : (
            <div className="space-y-6">
              <button
                type="button"
                className="inline-flex items-center gap-1 text-sm text-gray-500 transition hover:text-gray-800"
                onClick={() => setSelectedPreset(null)}
              >
                <span aria-hidden>←</span>
                重选预设
              </button>

              <div className="flex items-start gap-4 rounded-2xl border border-gray-200 bg-gradient-to-br from-gray-50 to-white p-5">
                <ProviderIcon
                  name={selectedPreset.name}
                  icon={selectedPreset.icon}
                  iconColor={selectedPreset.iconColor}
                  large
                />
                <div className="min-w-0 flex-1">
                  <div className="text-lg font-semibold text-gray-900">{selectedPreset.name}</div>
                  <div className="mt-1 flex flex-wrap items-center gap-2">
                    <span className="rounded-full bg-white px-2.5 py-0.5 text-xs text-gray-600 ring-1 ring-gray-200">
                      {WIRE_BADGE[selectedPreset.wireFormat] ?? selectedPreset.wireFormat}
                    </span>
                    <span className="truncate font-mono text-xs text-gray-500">
                      {selectedPreset.defaultModel}
                    </span>
                  </div>
                </div>
              </div>

              <div className="grid gap-5 sm:grid-cols-2">
                <Field label="显示名称" className="sm:col-span-2">
                  <input
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    className={inputClass}
                  />
                </Field>
                {needsBaseUrl && (
                  <Field
                    label="Base URL"
                    hint="必填；预设里的 localhost 只是文档示例，请填你的真实地址"
                    className="sm:col-span-2"
                  >
                    <input
                      value={presetBaseUrl}
                      onChange={(e) => setPresetBaseUrl(e.target.value)}
                      placeholder={selectedPreset.baseUrl || 'http://192.168.x.x:30000/v1'}
                      className={inputClass + ' font-mono text-[13px]'}
                    />
                  </Field>
                )}
                <Field label="API Key" hint="可选；本地或内网 API 可不填" className="sm:col-span-2">
                  <input
                    type="password"
                    autoComplete="off"
                    placeholder="可留空"
                    value={apiKey}
                    onChange={(e) => setApiKey(e.target.value)}
                    className={inputClass}
                  />
                </Field>
                <Field label="初始模型" hint="创建后可在供应商下继续添加更多模型">
                  <input
                    value={modelId}
                    onChange={(e) => setModelId(e.target.value)}
                    placeholder={needsBaseUrl ? '上游模型名' : undefined}
                    className={inputClass + ' font-mono'}
                  />
                </Field>
                <label className="flex cursor-pointer items-start gap-2 text-sm text-gray-700 sm:col-span-2">
                  <input
                    type="checkbox"
                    className="mt-1"
                    checked={dsmlCompat}
                    onChange={(e) => setDsmlCompat(e.target.checked)}
                  />
                  <span>
                    <span className="font-medium">DSML 兼容</span>
                    <span className="mt-0.5 block text-xs text-gray-500">
                      DeepSeek：编码 Tools/tool_result + 解析正文 DSML tool_calls。默认关。
                    </span>
                  </span>
                </label>
              </div>
            </div>
          )}
        </div>
      )}

      {tab === 'custom' && (
        <div className="mt-6 grid gap-5 sm:grid-cols-2">
          <Field label="显示名称" className="sm:col-span-2">
            <input
              value={customName}
              onChange={(e) => setCustomName(e.target.value)}
              placeholder="例如 My OpenAI Proxy"
              className={inputClass}
            />
          </Field>
          <Field label="Base URL" className="sm:col-span-2">
            <input
              value={baseUrl}
              onChange={(e) => setBaseUrl(e.target.value)}
              placeholder="https://api.example.com/v1"
              className={inputClass + ' font-mono text-[13px]'}
            />
          </Field>
          <Field label="Wire 格式">
            <select
              value={wireFormat}
              onChange={(e) => setWireFormat(e.target.value as LlmWireFormat)}
              className={selectClass}
            >
              {WIRE_OPTIONS.map((o) => (
                <option key={o.value} value={o.value}>
                  {o.label}
                </option>
              ))}
            </select>
          </Field>
          <Field label="API Key" hint="可选；不需要鉴权时可留空">
            <input
              type="password"
              autoComplete="off"
              placeholder="可留空"
              value={customKey}
              onChange={(e) => setCustomKey(e.target.value)}
              className={inputClass}
            />
          </Field>
          <Field label="初始模型" hint="可选，稍后在供应商下添加" className="sm:col-span-2">
            <input
              value={initialModel}
              onChange={(e) => setInitialModel(e.target.value)}
              placeholder="gpt-4o"
              className={inputClass + ' font-mono'}
            />
          </Field>
          <label className="flex cursor-pointer items-start gap-2 text-sm text-gray-700 sm:col-span-2">
            <input
              type="checkbox"
              className="mt-1"
              checked={dsmlCompat}
              onChange={(e) => setDsmlCompat(e.target.checked)}
            />
            <span>
              <span className="font-medium">DSML 兼容</span>
              <span className="mt-0.5 block text-xs text-gray-500">
                DeepSeek：编码 Tools/tool_result + 解析正文 DSML tool_calls。默认关。
              </span>
            </span>
          </label>
        </div>
      )}
    </Modal>
  )
}
