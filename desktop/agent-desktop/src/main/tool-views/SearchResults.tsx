import type { SearchResultView } from '../../lib/tool-result-view'
import { ResultFailure } from './ResultFailure'

function displayUrl(url: string): string {
  try {
    const parsed = new URL(url)
    return `${parsed.host}${parsed.pathname === '/' ? '' : parsed.pathname}`
  } catch {
    return url
  }
}

/**
 * `web::search` 结果：标题可点、域名次之、摘要压一行。searxng 不可用时给
 * 的错误 payload（error + hint）也在这里显式呈现，而不是退成一段 JSON。
 */
export function SearchResults({ view }: { view: SearchResultView }) {
  if (view.error) {
    return (
      <div className="tv tv-search" data-tone="err">
        <ResultFailure
          reason={view.error}
          hint={view.hint}
          next="确认本机 searxng 在运行（SEARXNG_URL），或换关键词重试。"
        />
      </div>
    )
  }

  return (
    <div className="tv tv-search" data-tone="ok">
      <div className="tv-meta">
        {view.query ? <code className="tv-query">“{view.query}”</code> : null}
        <span className="tv-chip">{view.items.length} 条结果</span>
      </div>

      {view.items.length > 0 ? (
        <ol className="tv-list tv-results">
          {view.items.map((item, index) => (
            <li className="tv-result" key={`${index}#${item.url}`}>
              {/^https?:\/\//i.test(item.url) ? (
                <a
                  className="tv-result-title"
                  href={item.url}
                  target="_blank"
                  rel="noreferrer noopener"
                >
                  {item.title}
                </a>
              ) : (
                <span className="tv-result-title">{item.title}</span>
              )}
              <span className="tv-result-url" title={item.url}>
                {displayUrl(item.url)}
              </span>
              {item.snippet ? <p className="tv-result-snippet">{item.snippet}</p> : null}
            </li>
          ))}
        </ol>
      ) : (
        <>
          <p className="tv-empty">{view.notice || '没有找到结果。'}</p>
          <p className="tv-next">下一步：换更具体的关键词，或用英文关键词重试。</p>
        </>
      )}
    </div>
  )
}
