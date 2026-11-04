/**
 * The code-changes pane: the patch of the most recent apply-patch call.
 *
 * "Most recent with a patch", not "most recent tool": once the model applies a
 * change and runs the tests, the pane must still show the change, not empty out
 * because the last call was a shell command. The status badge comes from that
 * call, so a refusal on a remote workspace reads as failed instead of looking
 * like the edit landed.
 */
import { useDesktop } from '../../store'
import { toolLabel } from '../../fixtures'
import { parsePatch } from '../../lib/diff-parse'
import type { DiffFile, DiffLine } from '../../lib/diff-parse'
import type { ToolCard } from '../../types'

const STATUS_TEXT: Record<ToolCard['status'], string> = {
  running: '应用中',
  done: '已应用',
  error: '失败',
}

export function DiffSurface() {
  const { session } = useDesktop()
  const card = lastPatchCard(session.messages.flatMap((message) => message.tools))

  if (!card?.diff) {
    return (
      <p className="surface-empty" aria-label="代码更改">
        还没有代码更改。模型用「应用补丁」改文件时，补丁会显示在这里。
      </p>
    )
  }

  const parsed = parsePatch(card.diff)

  return (
    <div className="diff-pane" aria-label="代码更改">
      <div className="diff-head">
        <span className="diff-badge" data-status={card.status}>
          {STATUS_TEXT[card.status]}
        </span>
        <span className="diff-tool">{toolLabel(card.name)}</span>
        <span className="diff-stat">
          {parsed.files.length > 0 ? (
            <>
              <span className="diff-plus">+{parsed.added}</span>
              <span className="diff-minus">−{parsed.removed}</span>
            </>
          ) : null}
        </span>
      </div>
      {parsed.files.length === 0 ? (
        // Not a shape this parser knows: show exactly what the model wrote
        // rather than pretending the patch was empty.
        <pre className="diff-raw">{card.diff}</pre>
      ) : (
        parsed.files.map((file, index) => (
          <DiffFileBlock key={`${file.path}:${index}`} file={file} />
        ))
      )}
      {card.diffTruncated ? <p className="diff-note">补丁过长，只显示前 64 KiB。</p> : null}
      {parsed.truncated ? (
        <p className="diff-note">补丁行数过多，只绘制前 {parsed.lineCount} 行。</p>
      ) : null}
    </div>
  )
}

function DiffFileBlock({ file }: { file: DiffFile }) {
  return (
    <section className="diff-file">
      <header className="diff-file-head">
        <span className="diff-file-status" data-status={file.status}>
          {file.status === 'added'
            ? '新增'
            : file.status === 'deleted'
              ? '删除'
              : file.status === 'renamed'
                ? '重命名'
                : '修改'}
        </span>
        <span className="diff-file-path">{file.path}</span>
        {file.oldPath ? <span className="diff-file-old">← {file.oldPath}</span> : null}
        <span className="diff-file-stat">
          <span className="diff-plus">+{file.added}</span>
          <span className="diff-minus">−{file.removed}</span>
        </span>
      </header>
      {file.binary ? <p className="diff-note">二进制文件，无法显示内容。</p> : null}
      {file.hunks.map((hunk, index) => (
        <div className="diff-hunk" key={`${file.path}:hunk:${index}`}>
          {hunk.header ? <div className="diff-hunk-head">{hunk.header}</div> : null}
          {hunk.lines.map((line, i) => (
            <DiffRow key={i} line={line} numbered={hunk.numbered} />
          ))}
        </div>
      ))}
    </section>
  )
}

function DiffRow({ line, numbered }: { line: DiffLine; numbered: boolean }) {
  const marker =
    line.kind === 'add' ? '+' : line.kind === 'del' ? '−' : line.kind === 'note' ? '\\' : ' '
  return (
    <div className="diff-row" data-kind={line.kind}>
      <span className="diff-ln">{numbered && line.oldNo !== null ? line.oldNo : ''}</span>
      <span className="diff-ln">{numbered && line.newNo !== null ? line.newNo : ''}</span>
      <span className="diff-mark">{marker}</span>
      <span className="diff-text">{line.text || ' '}</span>
    </div>
  )
}

/** The newest tool card that carries a patch (and the newest such call wins). */
export function lastPatchCard(tools: ToolCard[]): ToolCard | null {
  for (let i = tools.length - 1; i >= 0; i -= 1) {
    const tool = tools[i]
    if (tool?.diff) return tool
  }
  return null
}
