import type { DesktopModel, DesktopProvider } from '../../../llm/types'
import { ProviderIcon } from '../ProviderIcon'

/**
 * 左栏供应商列表；窄容器时由 CSS 变顶部横向 chips。
 *
 * 只负责选择与概览——连接配置、上游同步、模型开关都在右栏。
 */
export function ProviderRail({
  providers,
  models,
  activeModelId,
  selectedId,
  onSelect,
  onAdd,
}: {
  providers: DesktopProvider[]
  models: DesktopModel[]
  activeModelId: string | null
  selectedId: string | null
  onSelect: (providerId: string) => void
  onAdd: () => void
}) {
  return (
    <aside className="provider-rail" aria-label="提供商">
      <div className="provider-rail-head">
        <strong>提供商</strong>
        <button type="button" className="btn ghost" onClick={onAdd}>
          添加
        </button>
      </div>
      {providers.length === 0 ? (
        <p className="settings-row-note">尚未添加</p>
      ) : (
        <ul className="provider-rail-list">
          {providers.map((provider) => {
            const providerModels = models.filter((item) => item.providerId === provider.id)
            const enabledCount = providerModels.filter((item) => item.enabled).length
            const isDefault = providerModels.some((item) => item.id === activeModelId)
            const selected = provider.id === selectedId
            return (
              <li key={provider.id}>
                <button
                  type="button"
                  className={selected ? 'provider-rail-item on' : 'provider-rail-item'}
                  aria-current={selected}
                  title={provider.name}
                  onClick={() => onSelect(provider.id)}
                >
                  <ProviderIcon presetId={provider.presetId} name={provider.name} size={26} />
                  <span className="provider-rail-copy">
                    <strong>{provider.name}</strong>
                    <span>
                      {enabledCount}/{providerModels.length} 可用
                    </span>
                  </span>
                  {isDefault ? <i className="provider-rail-badge">默认</i> : null}
                </button>
              </li>
            )
          })}
        </ul>
      )}
    </aside>
  )
}
