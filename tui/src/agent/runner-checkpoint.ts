/**
 * Run 进度落盘与收尾测量：流式中的节流 checkpoint、文件改动 tally、
 * 以及失败原因截断。runner 主循环只负责把这些挂到正确的时机上。
 */
import type { RunParams, StreamBlock } from './types.js'
import { coalesceBlocks } from './snapshot.js'
import type { RunnerDeps } from './runner-support.js'

const CHECKPOINT_MS = 3000
const DRAFT_CHECKPOINT_MS = 1000

/**
 * Persist progress while the run is still streaming. Without this the session
 * file was written only once, in the runner's `finally`: a killed host lost the
 * whole turn, and a conversation whose first turn never finished had no file
 * at all (it vanished from the sidebar after a restart).
 *
 * The answer being written is not in `blocks` yet (the round holds it until its
 * tool-call set is known), so it travels as the snapshot's draft. That draft is
 * the only thing a kill can still lose, and losing up to 3s of it — or all of a
 * short answer — is what made the old crash report look like "nothing was
 * generated". While there is text to protect the checkpoint runs on a shorter
 * clock; an idle stream keeps the cheaper cadence.
 */
export function createRunCheckpoint(
  params: RunParams,
  messages: RunParams['messages'],
  blocks: StreamBlock[],
  pending: { text: string },
): (force?: boolean) => void {
  let lastCheckpoint = 0
  return (force = false): void => {
    if (!params.onProgress) return
    const now = Date.now()
    const interval = pending.text.trim() ? DRAFT_CHECKPOINT_MS : CHECKPOINT_MS
    if (!force && now - lastCheckpoint < interval) return
    lastCheckpoint = now
    const draft = pending.text.trim()
    params.onProgress({
      messages: [...messages],
      blocks: coalesceBlocks(blocks),
      title: params.prompt.slice(0, 40),
      ...(draft ? { pendingText: draft } : {}),
    })
  }
}

/**
 * The run's one file-edit tally. Only a round that actually ends the run
 * calls it: a stream resume or a continuation round has not finished the
 * work, and `finish()` is a one-shot measurement.
 */
export async function finalizeEditTally(runDeps: RunnerDeps): Promise<StreamBlock | null> {
  const ledger = runDeps.fileEdits
  if (!ledger) return null
  // The workspace itself is the last word on what changed: it sees a shell
  // command's output file, a script's writes, a formatter. Rows replace the
  // per-call guesses for the same paths; nothing else is touched.
  const measured = runDeps.workspaceChanges ? await runDeps.workspaceChanges.finish() : []
  if (measured.length > 0) ledger.applySnapshot(measured)
  const editNote = ledger.formatMeta()
  if (!editNote) return null
  const meta: StreamBlock = {
    kind: 'meta',
    metaKind: 'file-edits',
    text: editNote,
    // The same rows in a form a structured client can draw: `text` is the
    // CLI's list, and parsing it back would re-break on paths with spaces.
    files: ledger.entries().map(({ path, added, removed, unknown }) => ({
      path,
      added,
      removed,
      ...(unknown ? { unknown: true } : {}),
    })),
  }
  ledger.clear()
  return meta
}

/**
 * Bound the error text shown to the reader. Never swallow the reason: "run
 * failed" alone hides protocol/endpoint problems (e.g. a gateway answering in
 * the wrong wire protocol looks like an empty answer). The old 200-char cap cut
 * provider error bodies mid-JSON, so the user could not see the status code and
 * the endpoint's explanation. Keep a generous ceiling only as a guard against a
 * pathological multi-MB response, and mark it when it actually applies.
 */
export function failureDetail(reason: string): string {
  const ERROR_TEXT_LIMIT = 8_000
  return reason.length > ERROR_TEXT_LIMIT
    ? `${reason.slice(0, ERROR_TEXT_LIMIT)}\n…（错误信息过长，已截断；完整内容见日志）`
    : reason
}
