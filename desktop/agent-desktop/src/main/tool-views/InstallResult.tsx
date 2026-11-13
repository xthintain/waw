import type { InstallResultView } from '../../lib/tool-result-view'
import { ResultFailure } from './ResultFailure'

/**
 * `plugin::install`：npm 包给 id/包名/状态，skill 书给 installPath/文件数。
 * 两种形态都收敛到同一组摘要行；缺字段的行不显示，不留空标签。
 */
export function InstallResult({ view }: { view: InstallResultView }) {
  if (view.error) {
    return (
      <div className="tv tv-install" data-tone="err">
        <ResultFailure reason={view.error} next="检查 ref、网络与插件 Hub 状态，修正后重新安装。" />
      </div>
    )
  }

  const known = Boolean(view.name || view.id || view.ref)
  const active = view.status === 'active' || view.status === 'running'

  return (
    <div className="tv tv-install" data-tone="ok">
      <div className="tv-meta">
        {view.name ? <strong className="tv-install-name">{view.name}</strong> : null}
        {view.kind === 'skill' ? <span className="tv-chip">skill 书</span> : null}
        {view.status ? (
          <span className="tv-chip" data-tone={active ? 'ok' : 'muted'}>
            {view.status}
          </span>
        ) : null}
      </div>

      {view.ref ? <code className="tv-path">{view.ref}</code> : null}
      {view.description ? <p className="tv-install-desc">{view.description}</p> : null}

      <div className="tv-meta">
        {view.toolCount !== null ? (
          <span className="tv-chip">已注册 {view.toolCount} 个工具</span>
        ) : null}
        {view.files !== null ? <span className="tv-chip">安装 {view.files} 个文件</span> : null}
      </div>

      {view.tools.length > 0 ? <code className="tv-path">{view.tools.join(', ')}</code> : null}
      {view.installPath ? <code className="tv-path">{view.installPath}</code> : null}
      {view.statusMessage ? (
        <p className="tv-hint" data-tone="err">
          {view.statusMessage}
        </p>
      ) : null}

      {!known ? (
        <>
          <p className="tv-empty">安装结果里没有插件名或 id。</p>
          <p className="tv-next">下一步：展开参数确认 ref，或运行 plugin::list 看 Hub 状态。</p>
        </>
      ) : null}
    </div>
  )
}
