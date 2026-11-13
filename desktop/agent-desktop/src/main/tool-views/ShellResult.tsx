import type { ShellResultView } from '../../lib/tool-result-view'

/**
 * shell 输出：exit / 超时 / 截断先回答「跑成了没有」，再分 stdout、stderr。
 * stderr 单独用错误色标出——混在一段文本里正是通用 JSON 卡最难读的地方。
 */
export function ShellResult({ view }: { view: ShellResultView }) {
  const stdout = view.stdout.trim()
  const stderr = view.stderr.trim()
  const empty = !stdout && !stderr
  const failed = view.timedOut || (view.exitCode !== null && view.exitCode !== 0)

  return (
    <div className="tv tv-shell" data-tone={failed ? 'err' : 'ok'}>
      <div className="tv-meta">
        {view.exitCode !== null ? (
          <span className="tv-chip" data-tone={view.exitCode === 0 ? 'ok' : 'err'}>
            exit {view.exitCode}
          </span>
        ) : null}
        {view.timedOut ? (
          <span className="tv-chip" data-tone="err">
            超时
          </span>
        ) : null}
        {view.truncated ? (
          <span className="tv-chip" data-tone="warn">
            输出已截断
          </span>
        ) : null}
      </div>

      {view.hint ? <p className="tv-hint">{view.hint}</p> : null}

      {stdout ? (
        <section className="tv-block">
          <div className="tv-label">stdout</div>
          <pre className="tv-pre">{view.stdout}</pre>
        </section>
      ) : null}
      {stderr ? (
        <section className="tv-block" data-tone="err">
          <div className="tv-label">stderr</div>
          <pre className="tv-pre">{view.stderr}</pre>
        </section>
      ) : null}

      {empty ? (
        <p className="tv-empty">{failed ? '命令失败，但没有输出。' : '命令成功，没有输出。'}</p>
      ) : null}
      {empty && failed ? (
        <p className="tv-next">
          下一步：检查命令本身与工作目录；stderr 为空时加 -v/--debug 再跑一次。
        </p>
      ) : null}
    </div>
  )
}
