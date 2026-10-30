import { useState } from 'react'
import { AUTH_OPTIONS, WIRE_OPTIONS, getPresetById, wireLabel } from '../../../llm/presets'
import type { AuthStrategy, DesktopProvider, WireFormat } from '../../../llm/types'
import { ProbeModelsField } from '../ProbeModelsField'
import { ProviderIcon } from '../ProviderIcon'
import { ThemeSelect } from '../ThemeSelect'
import { Field } from './Field'

/** 添加预设 / Custom / 编辑提供商：基础连接信息一次配齐。 */
export function ProviderSetupSheet({
  mode,
  presetId,
  provider,
  error,
  busy = false,
  onCancel,
  onSubmitPreset,
  onSubmitCustom,
  onSubmitEdit,
  onDelete,
}: {
  mode: 'add-preset' | 'add-custom' | 'edit'
  presetId?: string
  provider?: DesktopProvider
  error: string
  busy?: boolean
  onCancel: () => void
  onSubmitPreset?: (input: {
    presetId: string
    apiKey?: string
    name?: string
    baseUrl?: string
    modelId?: string
  }) => void
  onSubmitCustom?: (input: {
    name: string
    baseUrl: string
    apiKey?: string
    wireFormat: WireFormat
    authStrategy: AuthStrategy
    initialModelId?: string
    extraModelIds?: string[]
  }) => void
  onSubmitEdit?: (patch: {
    name?: string
    baseUrl?: string
    apiKey?: string
    wireFormat?: WireFormat
    authStrategy?: AuthStrategy
  }) => void
  onDelete?: () => void
}) {
  const preset = presetId ? getPresetById(presetId) : undefined
  const [name, setName] = useState(
    mode === 'edit' ? (provider?.name ?? '') : mode === 'add-preset' ? (preset?.name ?? '') : '',
  )
  const [baseUrl, setBaseUrl] = useState(
    mode === 'edit'
      ? (provider?.baseUrl ?? '')
      : mode === 'add-preset'
        ? (preset?.baseUrl ?? '')
        : '',
  )
  const [apiKey, setApiKey] = useState(mode === 'edit' ? (provider?.apiKey ?? '') : '')
  const [modelId, setModelId] = useState(
    mode === 'add-preset' ? (preset?.defaultModel ?? '') : mode === 'add-custom' ? '' : '',
  )
  const [extraModelIds, setExtraModelIds] = useState<string[]>([])
  const [wireFormat, setWireFormat] = useState<WireFormat>(
    mode === 'edit'
      ? (provider?.wireFormat ?? 'openai_chat')
      : mode === 'add-preset'
        ? (preset?.wireFormat ?? 'openai_chat')
        : 'openai_chat',
  )
  const [authStrategy, setAuthStrategy] = useState<AuthStrategy>(
    mode === 'edit'
      ? (provider?.authStrategy ?? 'bearer')
      : mode === 'add-preset'
        ? (preset?.authStrategy ?? 'bearer')
        : 'bearer',
  )

  const title =
    mode === 'edit'
      ? `配置 · ${provider?.name ?? ''}`
      : mode === 'add-preset'
        ? `添加 · ${preset?.name ?? ''}`
        : 'Custom · DIY'

  if (mode === 'add-preset' && !preset) {
    return (
      <section className="settings-section">
        <p className="settings-row-note">预设不存在。</p>
        <button type="button" className="btn ghost" onClick={onCancel}>
          返回
        </button>
      </section>
    )
  }

  return (
    <section className="settings-section">
      <div className="models-form-head">
        <div className="models-form-title">
          <ProviderIcon
            presetId={mode === 'edit' ? provider?.presetId : preset?.id}
            name={mode === 'edit' ? provider?.name : (preset?.name ?? name)}
            size={36}
          />
          <div>
            <h3>{title}</h3>
            {mode !== 'edit' ? (
              <p className="settings-row-note">添加后会自动拉取上游模型（默认隐藏，按需启用）</p>
            ) : null}
          </div>
        </div>
        <button type="button" className="btn ghost" onClick={onCancel}>
          返回
        </button>
      </div>

      <div className="models-box">
        <Field label="显示名">
          <input
            className="theme-field wide"
            value={name}
            onChange={(event) => setName(event.target.value)}
          />
        </Field>
        <Field label="API Key">
          <input
            className="theme-field wide"
            type="password"
            autoFocus
            value={apiKey}
            placeholder="sk-…"
            onChange={(event) => setApiKey(event.target.value)}
          />
        </Field>
        <Field label="Base URL">
          <input
            className="theme-field wide"
            value={baseUrl}
            placeholder="https://api.example.com/v1"
            onChange={(event) => setBaseUrl(event.target.value)}
          />
        </Field>

        {mode === 'add-preset' ? (
          <Field label="默认模型 ID">
            <input
              className="theme-field wide"
              value={modelId}
              onChange={(event) => setModelId(event.target.value)}
            />
          </Field>
        ) : null}

        {mode === 'add-custom' || (mode === 'edit' && !provider?.presetId) ? (
          <>
            <Field label="接口协议">
              <ThemeSelect
                value={wireFormat}
                ariaLabel="接口协议"
                options={[...WIRE_OPTIONS]}
                onChange={(value) => {
                  const wire = value as WireFormat
                  setWireFormat(wire)
                  setAuthStrategy(wire === 'anthropic_messages' ? 'anthropic' : 'bearer')
                }}
              />
            </Field>
            <Field label="鉴权">
              <ThemeSelect
                value={authStrategy}
                ariaLabel="鉴权"
                options={[...AUTH_OPTIONS]}
                onChange={(value) => setAuthStrategy(value as AuthStrategy)}
              />
            </Field>
          </>
        ) : null}

        {mode === 'add-custom' ? (
          <ProbeModelsField
            baseUrl={baseUrl}
            apiKey={apiKey}
            wireFormat={wireFormat}
            authStrategy={authStrategy}
            modelId={modelId}
            onModelId={setModelId}
            extraIds={extraModelIds}
            onExtraIds={setExtraModelIds}
          />
        ) : null}

        {mode === 'add-preset' || (mode === 'edit' && provider?.presetId) ? (
          <p className="settings-row-note">
            {wireLabel(
              mode === 'edit'
                ? (provider?.wireFormat ?? wireFormat)
                : (preset?.wireFormat ?? wireFormat),
            )}
          </p>
        ) : null}
      </div>

      {error ? <p className="form-error">{error}</p> : null}
      <div className="models-form-actions">
        {mode === 'edit' && onDelete ? (
          <button type="button" className="btn ghost danger" disabled={busy} onClick={onDelete}>
            删除提供商
          </button>
        ) : null}
        <button type="button" className="btn ghost" disabled={busy} onClick={onCancel}>
          取消
        </button>
        <button
          type="button"
          className="btn solid"
          disabled={busy}
          onClick={() => {
            if (mode === 'add-preset' && preset && onSubmitPreset) {
              onSubmitPreset({
                presetId: preset.id,
                apiKey,
                name: name.trim() || preset.name,
                baseUrl: baseUrl.trim() || preset.baseUrl,
                modelId: modelId.trim() || preset.defaultModel,
              })
              return
            }
            if (mode === 'add-custom' && onSubmitCustom) {
              onSubmitCustom({
                name,
                baseUrl,
                apiKey,
                wireFormat,
                authStrategy,
                initialModelId: modelId.trim() || undefined,
                extraModelIds,
              })
              return
            }
            if (mode === 'edit' && onSubmitEdit) {
              onSubmitEdit({
                name,
                baseUrl,
                apiKey,
                ...(provider?.presetId ? {} : { wireFormat, authStrategy }),
              })
            }
          }}
        >
          {busy ? '处理中…' : mode === 'edit' ? '保存配置' : '添加'}
        </button>
      </div>
    </section>
  )
}
