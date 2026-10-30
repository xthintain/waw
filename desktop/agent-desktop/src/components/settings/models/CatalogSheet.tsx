import { useMemo, useState } from 'react'
import {
  PROVIDER_PRESETS,
  categoryLabel,
  isCommonPreset,
  sortPresetsForCatalog,
  wireLabel,
} from '../../../llm/presets'
import type { ProviderPreset } from '../../../llm/types'
import { ProviderIcon } from '../ProviderIcon'

/**
 * 添加提供商：搜索 + 常用/其他 + Custom。
 *
 * 不再分页：列表本身在可滚动的设置内容区里，分页只会让搜索少看到结果。
 */
export function CatalogSheet({
  installedIds,
  onPick,
  onCustom,
  onCancel,
}: {
  installedIds: Set<string>
  onPick: (presetId: string) => void
  onCustom: () => void
  onCancel: () => void
}) {
  const [query, setQuery] = useState('')

  const available = useMemo(
    () => sortPresetsForCatalog(PROVIDER_PRESETS.filter((preset) => !installedIds.has(preset.id))),
    [installedIds],
  )
  const normalized = query.trim().toLowerCase()
  const filtered = normalized
    ? available.filter((preset) => matchesCatalogQuery(preset, normalized))
    : available
  const common = filtered.filter((preset) => isCommonPreset(preset.id))
  const other = filtered.filter((preset) => !isCommonPreset(preset.id))

  return (
    <section className="settings-section">
      <div className="models-form-head">
        <div className="models-form-title">
          <div>
            <h3>添加提供商</h3>
            <p className="settings-row-note">选择预设，或自定义端点；添加后会自动拉取上游模型</p>
          </div>
        </div>
        <button type="button" className="btn ghost" onClick={onCancel}>
          返回
        </button>
      </div>

      <div className="catalog-search">
        <svg className="catalog-search-icon" width="14" height="14" viewBox="0 0 14 14" aria-hidden>
          <circle cx="6" cy="6" r="4.25" fill="none" stroke="currentColor" strokeWidth="1.4" />
          <path
            d="M9.2 9.2 12 12"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.4"
            strokeLinecap="round"
          />
        </svg>
        <input
          className="theme-field catalog-search-input"
          type="search"
          value={query}
          placeholder="搜索提供商名称、模型或 URL…"
          aria-label="搜索提供商"
          onChange={(event) => setQuery(event.target.value)}
        />
        {normalized ? (
          <button
            type="button"
            className="catalog-search-clear"
            aria-label="清除搜索"
            onClick={() => setQuery('')}
          >
            清除
          </button>
        ) : null}
      </div>

      {available.length === 0 ? (
        <p className="settings-row-note models-empty">所有预设都已添加</p>
      ) : filtered.length === 0 ? (
        <p className="settings-row-note models-empty">无匹配结果</p>
      ) : (
        <div className="catalog-stack">
          {common.length > 0 ? (
            <>
              <div className="catalog-group-label">常用提供商</div>
              {common.map((preset) => (
                <CatalogPresetRow key={preset.id} preset={preset} onAdd={() => onPick(preset.id)} />
              ))}
            </>
          ) : null}
          {other.length > 0 ? (
            <>
              <div className="catalog-group-label">其他提供商</div>
              {other.map((preset) => (
                <CatalogPresetRow key={preset.id} preset={preset} onAdd={() => onPick(preset.id)} />
              ))}
            </>
          ) : null}
        </div>
      )}

      <div className="catalog-stack catalog-custom">
        <div className="catalog-row custom">
          <ProviderIcon name="Custom" size={32} />
          <div className="catalog-copy">
            <strong>Custom</strong>
            <span>完全自定义端点、协议与模型 ID</span>
          </div>
          <button
            type="button"
            className="btn ghost"
            onMouseDown={(event) => event.preventDefault()}
            onClick={onCustom}
          >
            DIY
          </button>
        </div>
      </div>
    </section>
  )
}

function CatalogPresetRow({ preset, onAdd }: { preset: ProviderPreset; onAdd: () => void }) {
  return (
    <div className="catalog-row">
      <ProviderIcon presetId={preset.id} name={preset.name} size={32} />
      <div className="catalog-copy">
        <strong>{preset.name}</strong>
        <span>
          {categoryLabel(preset.category)} · {wireLabel(preset.wireFormat)} · 默认{' '}
          {preset.defaultModel}
        </span>
        <span className="catalog-url">{preset.baseUrl}</span>
      </div>
      <button
        type="button"
        className="btn solid"
        onMouseDown={(event) => event.preventDefault()}
        onClick={onAdd}
      >
        添加
      </button>
    </div>
  )
}

function matchesCatalogQuery(preset: ProviderPreset, query: string): boolean {
  const haystack = [
    preset.id,
    preset.name,
    preset.baseUrl,
    preset.defaultModel,
    preset.websiteUrl,
    preset.apiKeyUrl ?? '',
    categoryLabel(preset.category),
    wireLabel(preset.wireFormat),
    isCommonPreset(preset.id) ? '常用' : '其他',
  ]
    .join(' ')
    .toLowerCase()
  return haystack.includes(query)
}
