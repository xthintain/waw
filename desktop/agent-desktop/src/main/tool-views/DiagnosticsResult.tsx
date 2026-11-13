import type { DiagnosticItem, DiagnosticsResultView } from '../../lib/tool-result-view'

function location(item: DiagnosticItem): string {
  if (!item.file) return '未知文件'
  const line = item.line !== null ? `:${item.line}` : ''
  const column = item.line !== null && item.column !== null ? `:${item.column}` : ''
  return `${item.file}${line}${column}`
}

/**
 * `code::syntax` 诊断：`文件:行:列` + 严重度 + 消息。
 *
 * 语法检查失败时宿主把 `isError` 置真，但 payload 仍是结构化的——这里照常
 * 列诊断，只在末尾加一句「修完重跑」，不退回 JSON。
 */
export function DiagnosticsResult({ view }: { view: DiagnosticsResultView }) {
  const failed = !view.ok || view.items.length > 0 || Boolean(view.error)

  return (
    <div className="tv tv-diag" data-tone={failed ? 'err' : 'ok'}>
      <div className="tv-meta">
        <span className="tv-chip" data-tone={failed ? 'err' : 'ok'}>
          {view.ok ? '通过' : '有问题'}
        </span>
        {view.filesChecked !== null ? (
          <span className="tv-chip">检查 {view.filesChecked} 个文件</span>
        ) : null}
        {view.items.length > 0 ? (
          <span className="tv-chip" data-tone="err">
            {view.items.length} 处诊断
          </span>
        ) : null}
        {view.truncated ? (
          <span className="tv-chip" data-tone="warn">
            文件过多，已截断
          </span>
        ) : null}
      </div>

      {view.error ? (
        <p className="tv-hint" data-tone="err">
          {view.error}
        </p>
      ) : null}

      {view.items.length > 0 ? (
        <ol className="tv-list tv-diags">
          {view.items.map((item, index) => (
            <li
              className="tv-diag-row"
              key={`${location(item)}#${index}`}
              data-tone={item.severity === 'error' ? 'err' : 'warn'}
            >
              <code className="tv-diag-loc">{location(item)}</code>
              <span className="tv-diag-sev">{item.severity}</span>
              <span className="tv-diag-msg">{item.message || '（诊断没有消息）'}</span>
            </li>
          ))}
        </ol>
      ) : !view.error ? (
        <p className="tv-empty">未发现语法问题。</p>
      ) : null}

      {view.missing.length > 0 ? (
        <ul className="tv-list tv-notes">
          {view.missing.map((item) => (
            <li key={item}>{item}</li>
          ))}
        </ul>
      ) : null}

      {failed ? <p className="tv-next">下一步：修正上述文件:行:列后重跑 code::syntax。</p> : null}
    </div>
  )
}
