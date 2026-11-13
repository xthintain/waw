import type { MemoryGraphResultView } from '../../lib/tool-result-view'
import { ResultFailure } from './ResultFailure'

/**
 * `mem::read_graph`：先给计数（实体/关系），再给类型分布与几个实体名。
 * 整张图可能上千行，聊天里需要的只是「有没有东西、记了些什么」。
 */
export function MemoryGraphResult({ view }: { view: MemoryGraphResultView }) {
  if (view.error) {
    return (
      <div className="tv tv-mem" data-tone="err">
        <ResultFailure
          reason={view.error}
          next="确认记忆目录可读；空图谱用 mem::create_entities 写入。"
        />
      </div>
    )
  }

  const empty = view.entities === 0 && view.relations === 0

  return (
    <div className="tv tv-mem" data-tone={empty ? 'muted' : 'ok'}>
      <div className="tv-meta">
        <span className="tv-chip">{view.entities} 个实体</span>
        <span className="tv-chip">{view.relations} 条关系</span>
      </div>

      {view.types.length > 0 ? (
        <div className="tv-typelist">
          {view.types.map((type) => (
            <span className="tv-type" key={type.type}>
              {type.type} · {type.count}
            </span>
          ))}
        </div>
      ) : null}

      {view.names.length > 0 ? <p className="tv-names">部分实体：{view.names.join('、')}</p> : null}

      {empty ? (
        <>
          <p className="tv-empty">知识图谱为空。</p>
          <p className="tv-next">下一步：用 mem::create_entities 记录第一条知识。</p>
        </>
      ) : null}
    </div>
  )
}
