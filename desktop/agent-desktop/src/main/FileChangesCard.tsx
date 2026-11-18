import { useState } from 'react'
import type { CSSProperties } from 'react'
import { changeBar, changeTotals, splitPath } from '../lib/file-edits'
import type { FileChange } from '../types'
import { UiSlot } from '../plugin/UiSlot'

/** Past this many rows the card opens collapsed, so a big run does not bury the answer. */
const OPEN_ROW_LIMIT = 8

/**
 * The run's changed files, as a diff-stat card.
 *
 * The host has always tallied them; the transcript used to receive that tally
 * as a `（提示）改动文件：` paragraph — a system note in the middle of the
 * answer, hand-aligned with spaces and impossible to scan. The same rows are a
 * card: file count and totals on the closed bar, then one line per file with
 * GitHub-style add/remove bars, so shape and size read at a glance.
 */
export function FileChangesCard({ changes }: { changes: FileChange[] }) {
  const totals = changeTotals(changes)
  const [open, setOpen] = useState(changes.length <= OPEN_ROW_LIMIT)
  const max = changes.reduce(
    (largest, change) => Math.max(largest, change.added + change.removed),
    0,
  )
  const changed = totals.added + totals.removed
  const addedShare = changed > 0 ? (totals.added / changed) * 100 : 0
  // Nothing counted at all: a +0 −0 would claim "no lines changed" when the
  // truth is "this machine cannot measure the write" (remote workspace).
  const noCounts = changed === 0 && totals.unknownFiles > 0
  const statTitle =
    totals.unknownFiles > 0 ? `${totals.unknownFiles} 个文件在远端修改，行数未统计` : undefined

  return (
    <section className="file-changes" aria-label="本轮改动文件">
      <button
        type="button"
        className="file-changes-head"
        aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
      >
        <span className="file-changes-chevron" data-open={open ? '1' : '0'} aria-hidden>
          ▾
        </span>
        <span className="file-changes-mark" aria-hidden>
          ±
        </span>
        <span className="file-changes-title">
          变更 <strong>{totals.files}</strong> 个文件
        </span>
        <span className="file-changes-stat" title={statTitle}>
          {noCounts ? (
            <span className="fc-unknown">—</span>
          ) : (
            <>
              <span className="fc-plus">+{totals.added}</span>
              <span className="fc-minus">−{totals.removed}</span>
              {totals.unknownFiles > 0 ? <span className="fc-unknown">?</span> : null}
            </>
          )}
        </span>
        <span className="file-changes-meter" aria-hidden>
          <i className="fc-bar-add" style={{ width: `${addedShare}%` }} />
          <i className="fc-bar-del" style={{ width: `${changed > 0 ? 100 - addedShare : 0}%` }} />
        </span>
      </button>
      {open ? (
        <ul className="file-changes-list">
          {changes.map((change) => (
            <FileChangeRow key={change.path} change={change} max={max} />
          ))}
        </ul>
      ) : null}
    </section>
  )
}

function FileChangeRow({ change, max }: { change: FileChange; max: number }) {
  const { dir, name } = splitPath(change.path)
  const bar = changeBar(change, max)
  const style = (share: number): CSSProperties => ({ width: `${(share * 100).toFixed(1)}%` })
  return (
    <li className="file-change" data-unknown={change.unknown ? '1' : undefined}>
      <UiSlot id="transcript.file-change">
        <span className="file-change-path" title={change.path}>
          {dir ? <span className="file-change-dir">{dir}</span> : null}
          <span className="file-change-name">{name}</span>
        </span>
      </UiSlot>
      <span className="file-change-meter" aria-hidden>
        <i className="fc-bar-add" style={style(bar.added)} />
        <i className="fc-bar-del" style={style(bar.removed)} />
      </span>
      {change.unknown ? (
        <span className="file-change-stat" title="远端修改，行数未统计">
          <span className="fc-unknown">—</span>
        </span>
      ) : (
        <span className="file-change-stat">
          <span className="fc-plus">+{change.added}</span>
          <span className="fc-minus">−{change.removed}</span>
        </span>
      )}
    </li>
  )
}
