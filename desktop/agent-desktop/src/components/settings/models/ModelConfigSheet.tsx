import { useEffect, useState } from 'react'
import { formatTokens } from '../../../llm/format'
import { confirmRequest } from '../../../lib/dialog-request'
import { deriveModelConfig, isModelAuto } from '../../../llm/model-auto'
import {
  MAPPABLE_EFFORTS,
  REASONING_DIALECT_OPTIONS,
  REASONING_OPTIONS,
  defaultEffortWireValues,
  resolveEffortWireValue,
  toggleSupportedEffort,
  type MappableEffort,
} from '../../../llm/reasoning'
import { removeModel, updateModel, updateProvider } from '../../../llm/store'
import {
  DEFAULT_MODEL_CAPABILITIES,
  MODEL_CAPABILITY_OPTIONS,
  type DesktopModel,
  type DesktopProvider,
  type ModelCapabilities,
  type ReasoningDialect,
  type ReasoningEffort,
} from '../../../llm/types'
import { ProviderIcon } from '../ProviderIcon'
import { ThemeSelect } from '../ThemeSelect'
import { Field } from './Field'

/**
 * 模型配置：基础三项常显，其余（多模态 / 上下文 / 推理映射）折叠。
 *
 * 折叠时给一行摘要，避免用户为了确认参数反复展开。「恢复自动」把高级字段
 * 重算回模型名推导出的默认值，保留请求 ID 与展示名。
 */
export function ModelConfigSheet({
  provider,
  model,
  error,
  busy,
  onCancel,
  onSaved,
  onError,
  setBusy,
}: {
  provider: DesktopProvider
  model: DesktopModel
  error: string
  busy: boolean
  onCancel: () => void
  onSaved: () => void
  onError: (reason: string) => void
  setBusy: (value: boolean) => void
}) {
  const [requestId, setRequestId] = useState(model.modelId)
  const [displayName, setDisplayName] = useState(model.label)
  const [enabled, setEnabled] = useState(model.enabled)
  const [capabilities, setCapabilities] = useState<ModelCapabilities>(
    model.capabilities ?? DEFAULT_MODEL_CAPABILITIES,
  )
  const [temperature, setTemperature] = useState(
    typeof provider.temperature === 'number' ? String(provider.temperature) : '',
  )
  const [contextTokens, setContextTokens] = useState(String(model.contextTokens ?? ''))
  const [compress, setCompress] = useState(String(model.compressThresholdTokens ?? ''))
  const [maxOutput, setMaxOutput] = useState(String(model.maxOutputTokens ?? ''))
  const [reasoningEnabled, setReasoningEnabled] = useState(model.reasoningEnabled)
  const [dialect, setDialect] = useState<ReasoningDialect>(model.reasoningDialect)
  const [supported, setSupported] = useState<ReasoningEffort[]>(model.supportedReasoningEfforts)
  const [defaultEffort, setDefaultEffort] = useState<ReasoningEffort>(model.defaultReasoningEffort)
  const [effortMap, setEffortMap] = useState<DesktopModel['reasoningEffortMap']>(
    model.reasoningEffortMap ?? {},
  )
  const [advanced, setAdvanced] = useState(false)
  const savedAuto = isModelAuto(model, provider)
  // Mirrors the form, not the saved row: editing a field flips the chip to
  // 「自定义」 immediately, and 恢复自动 flips it back without saving first.
  const [autoView, setAutoView] = useState(savedAuto)
  // A model that already deviates from the derived values is treated as
  // hand-tuned, so editing the context must not silently rewrite its
  // compression threshold.
  const [compressManual, setCompressManual] = useState(!savedAuto)

  useEffect(() => {
    setRequestId(model.modelId)
    setDisplayName(model.label)
    setEnabled(model.enabled)
    setCapabilities(model.capabilities ?? DEFAULT_MODEL_CAPABILITIES)
    setContextTokens(String(model.contextTokens ?? ''))
    setCompress(String(model.compressThresholdTokens ?? ''))
    setMaxOutput(String(model.maxOutputTokens ?? ''))
    setReasoningEnabled(model.reasoningEnabled)
    setDialect(model.reasoningDialect)
    setSupported(model.supportedReasoningEfforts)
    setDefaultEffort(model.defaultReasoningEffort)
    setEffortMap(model.reasoningEffortMap ?? {})
  }, [model])

  useEffect(() => {
    setTemperature(typeof provider.temperature === 'number' ? String(provider.temperature) : '')
  }, [provider.id, provider.temperature])

  const toggleCapability = (key: keyof ModelCapabilities) => {
    setAutoView(false)
    setCapabilities((current) => ({ ...current, [key]: !current[key] }))
  }

  const toggleSupported = (effort: ReasoningEffort) => {
    setAutoView(false)
    const next = toggleSupportedEffort({ reasoningEnabled, supported, defaultEffort }, effort)
    setReasoningEnabled(next.reasoningEnabled)
    setSupported(next.supported)
    setDefaultEffort(next.defaultEffort)
  }

  const changeContext = (raw: string) => {
    setAutoView(false)
    setContextTokens(raw)
    const n = Number(raw.trim())
    if (!compressManual && raw.trim() && Number.isFinite(n) && n >= 1024) {
      setCompress(String(Math.floor(n * 0.85)))
    }
  }

  const restoreAuto = () => {
    const derived = deriveModelConfig(model, provider)
    setCapabilities(derived.capabilities)
    setContextTokens(String(derived.contextTokens))
    setCompress(String(derived.compressThresholdTokens))
    setMaxOutput(String(derived.maxOutputTokens))
    setReasoningEnabled(derived.reasoningEnabled)
    setDialect(derived.reasoningDialect)
    setSupported(derived.supportedReasoningEfforts)
    setDefaultEffort(derived.defaultReasoningEffort)
    setEffortMap({})
    setCompressManual(false)
    setAutoView(true)
  }

  const save = () => {
    setBusy(true)
    const tempTrim = temperature.trim()
    const tempValue =
      tempTrim === ''
        ? null
        : (() => {
            const n = Number(tempTrim)
            return Number.isFinite(n) ? n : null
          })()
    const parsePositive = (raw: string, min: number): number | undefined => {
      const t = raw.trim()
      if (!t) return undefined
      const n = Number(t)
      if (!Number.isFinite(n) || n < min) return undefined
      return Math.floor(n)
    }
    void updateProvider(provider.id, { temperature: tempValue }).then((providerResult) => {
      if (!providerResult.ok) {
        setBusy(false)
        onError(providerResult.reason ?? '提供商保存失败')
        return
      }
      void updateModel(model.id, {
        modelId: requestId,
        label: displayName,
        enabled,
        capabilities,
        ...(parsePositive(contextTokens, 1024) !== undefined
          ? { contextTokens: parsePositive(contextTokens, 1024) }
          : {}),
        ...(parsePositive(compress, 512) !== undefined
          ? { compressThresholdTokens: parsePositive(compress, 512) }
          : {}),
        ...(parsePositive(maxOutput, 256) !== undefined
          ? { maxOutputTokens: parsePositive(maxOutput, 256) }
          : {}),
        reasoningEnabled,
        reasoningDialect: dialect,
        supportedReasoningEfforts: supported,
        defaultReasoningEffort: supported.includes(defaultEffort) ? defaultEffort : supported[0],
        reasoningEffortMap: effortMap,
      }).then((result) => {
        setBusy(false)
        if (!result.ok) {
          onError(result.reason ?? '保存失败')
          return
        }
        onSaved()
      })
    })
  }

  const remove = async () => {
    if (
      !(await confirmRequest({
        title: '删除模型',
        body: `「${model.label || model.modelId}」将从提供商中移除。`,
        confirmLabel: '删除',
        danger: true,
      }))
    )
      return
    setBusy(true)
    void removeModel(model.id).then(() => {
      setBusy(false)
      onSaved()
    })
  }

  const dialectNote = REASONING_DIALECT_OPTIONS.find((item) => item.value === dialect)?.note ?? ''
  const mapPreviewDialect = dialect === 'auto' ? 'openai_chat' : dialect
  const effortDefaults = defaultEffortWireValues(mapPreviewDialect)
  const summary = [
    `上下文 ${describeTokens(contextTokens)}`,
    `压缩 ${describeTokens(compress)}`,
    `输出 ${describeTokens(maxOutput)}`,
    reasoningEnabled ? `推理 ${defaultEffort}` : '推理关',
  ].join(' · ')

  return (
    <section className="settings-section">
      <div className="models-form-head">
        <div className="models-form-title">
          <ProviderIcon presetId={provider.presetId} name={provider.name} size={36} />
          <div>
            <h3>模型配置 · {model.label || model.modelId}</h3>
            <p className="settings-row-note">
              {provider.name} · <i className="chip">{autoView ? '自动' : '自定义'}</i>
            </p>
          </div>
        </div>
        <div className="models-head-actions">
          <button
            type="button"
            className="btn ghost"
            disabled={autoView || busy}
            title={autoView ? '高级参数均来自模型名推导' : '按模型名重新推导高级参数'}
            onClick={restoreAuto}
          >
            恢复自动
          </button>
          <button type="button" className="btn ghost" onClick={onCancel}>
            返回
          </button>
        </div>
      </div>

      <div className="models-box model-config-card">
        <Field label="请求模型 ID">
          <input
            className="theme-field wide"
            value={requestId}
            autoFocus
            onChange={(event) => setRequestId(event.target.value)}
          />
        </Field>
        <Field label="展示名称">
          <input
            className="theme-field wide"
            value={displayName}
            onChange={(event) => setDisplayName(event.target.value)}
          />
        </Field>
        <Field label="对话中可用">
          <button
            type="button"
            role="switch"
            aria-checked={enabled}
            className={enabled ? 'switch on' : 'switch'}
            onClick={() => setEnabled((value) => !value)}
          >
            <span />
          </button>
        </Field>
      </div>

      <div className="model-config-section">
        <button
          type="button"
          className="advanced-toggle"
          aria-expanded={advanced}
          onClick={() => setAdvanced((value) => !value)}
        >
          <span>
            <strong>高级参数</strong>
            <span className="settings-row-note">{summary}</span>
          </span>
          <span className="advanced-chevron" data-open={advanced ? '1' : '0'}>
            ▾
          </span>
        </button>

        {advanced ? (
          <div className="advanced-body">
            <Field label="多模态能力">
              <div className="capability-toggles" role="group" aria-label="多模态能力">
                {MODEL_CAPABILITY_OPTIONS.map((option) => {
                  const on = capabilities[option.key]
                  return (
                    <label
                      key={option.key}
                      className={on ? 'capability-option on' : 'capability-option'}
                    >
                      <input
                        type="checkbox"
                        checked={on}
                        onChange={() => toggleCapability(option.key)}
                      />
                      <span className="capability-option-copy">
                        <strong>{option.label}</strong>
                        <span>{option.note}</span>
                      </span>
                    </label>
                  )
                })}
              </div>
            </Field>
            <Field
              label="Temperature"
              note="提供商采样温度 0–2，对该提供商下的模型生效；留空不覆盖上游默认"
            >
              <input
                className="theme-field"
                type="number"
                min={0}
                max={2}
                step={0.1}
                value={temperature}
                placeholder="留空"
                onChange={(event) => setTemperature(event.target.value)}
              />
            </Field>
            <Field label="上下文窗口" note="tokens；留空不改。未手动改过压缩阈值时按 85% 自动推导">
              <input
                className="theme-field"
                type="number"
                min={1024}
                step={1024}
                value={contextTokens}
                placeholder="留空"
                onChange={(event) => changeContext(event.target.value)}
              />
            </Field>
            <Field
              label="自动压缩阈值"
              note="达到该 tokens 时启动后台模型摘要（≤10k tokens），下一轮使用摘要 + 最近消息；窗口 90% 为硬上限，届时同步抽取式压缩并继续本轮。建议设为窗口的 85%。"
            >
              <input
                className="theme-field"
                type="number"
                min={512}
                step={1024}
                value={compress}
                placeholder="留空"
                onChange={(event) => {
                  setCompressManual(true)
                  setAutoView(false)
                  setCompress(event.target.value)
                }}
              />
            </Field>
            <Field label="最大输出 tokens" note="max_tokens / max_output_tokens；留空不改">
              <input
                className="theme-field"
                type="number"
                min={256}
                step={256}
                value={maxOutput}
                placeholder="留空"
                onChange={(event) => {
                  setAutoView(false)
                  setMaxOutput(event.target.value)
                }}
              />
            </Field>
            <Field label="推理开关" note="关闭后不向上游传推理参数">
              <button
                type="button"
                role="switch"
                aria-checked={reasoningEnabled}
                className={reasoningEnabled ? 'switch on' : 'switch'}
                onClick={() => {
                  setAutoView(false)
                  setReasoningEnabled((value) => !value)
                }}
              >
                <span />
              </button>
            </Field>
            <Field label="推理方言" note={dialectNote}>
              <ThemeSelect
                value={dialect}
                ariaLabel="推理方言"
                options={REASONING_DIALECT_OPTIONS.map((item) => ({
                  value: item.value,
                  label: item.label,
                }))}
                onChange={(value) => {
                  setAutoView(false)
                  setDialect(value as ReasoningDialect)
                }}
              />
            </Field>
            <Field
              label="支持的推理强度"
              note={reasoningEnabled ? undefined : '模型未开启推理；选择任一强度会自动打开推理开关'}
            >
              <div className="segmented" role="group" aria-label="支持的推理强度">
                {REASONING_OPTIONS.map((option) => (
                  <button
                    key={option.value}
                    type="button"
                    className={supported.includes(option.value) ? 'on' : undefined}
                    aria-pressed={supported.includes(option.value)}
                    onClick={() => toggleSupported(option.value)}
                  >
                    {option.label}
                  </button>
                ))}
              </div>
            </Field>
            <Field label="默认推理强度">
              <ThemeSelect
                value={defaultEffort}
                ariaLabel="默认推理强度"
                options={REASONING_OPTIONS.filter((item) => supported.includes(item.value)).map(
                  (item) => ({ value: item.value, label: item.label }),
                )}
                onChange={(value) => {
                  setAutoView(false)
                  setDefaultEffort(value as ReasoningEffort)
                }}
              />
            </Field>
            <div className="effort-map">
              <div className="model-config-head">
                <strong>强度对齐映射</strong>
                <span className="settings-row-note">
                  UI → 上游取值；留空用方言默认
                  {dialect === 'auto' ? '（自动预览按 OpenAI Chat）' : ''}
                </span>
              </div>
              {MAPPABLE_EFFORTS.map((effort: MappableEffort) => {
                if (!supported.includes(effort)) return null
                const placeholder = effortDefaults[effort] ?? effort
                return (
                  <Field
                    key={effort}
                    label={REASONING_OPTIONS.find((item) => item.value === effort)?.label ?? effort}
                    note={`默认 ${placeholder} · 当前生效 ${resolveEffortWireValue(mapPreviewDialect, effort, effortMap)}`}
                  >
                    <input
                      className="theme-field"
                      value={effortMap[effort] ?? ''}
                      placeholder={placeholder}
                      disabled={!reasoningEnabled}
                      onChange={(event) => {
                        setAutoView(false)
                        setEffortMap((current) => ({
                          ...current,
                          [effort]: event.target.value,
                        }))
                      }}
                    />
                  </Field>
                )
              })}
            </div>
          </div>
        ) : null}
      </div>

      {error ? <p className="form-error">{error}</p> : null}
      <div className="models-form-actions">
        <button type="button" className="btn ghost danger" disabled={busy} onClick={remove}>
          删除此模型
        </button>
        <button type="button" className="btn ghost" disabled={busy} onClick={onCancel}>
          取消
        </button>
        <button type="button" className="btn solid" disabled={busy} onClick={save}>
          {busy ? '保存中…' : '保存配置'}
        </button>
      </div>
    </section>
  )
}

function describeTokens(raw: string): string {
  const n = Number(raw.trim())
  if (!raw.trim() || !Number.isFinite(n) || n <= 0) return '—'
  return formatTokens(Math.floor(n))
}
