/**
 * The gallery's reply, in the shape `ui::present` returns to the model.
 *
 * Mirrors web `PresentPanel.submit()` exactly: a plain "select" with neither a
 * pick nor a comment degrades to "reject", and the titles array lets the model
 * talk about what was chosen without mapping ids itself.
 */
import type { TuiPresentItem, TuiPresentRequest } from './tui-types'

export type PresentAction = 'select' | 'skip' | 'ack' | 'reject'

export function presentItemId(item: TuiPresentItem, index: number): string {
  return item.id?.trim() || `i${index + 1}`
}

export function buildPresentAnswer(args: {
  request: TuiPresentRequest
  selected: string[]
  comment?: string
  action: PresentAction
}): string {
  const { request } = args
  const mode = request.mode ?? 'pick_one'
  const comment = args.comment?.trim() ?? ''
  const chosen = args.action === 'skip' || args.action === 'reject' ? [] : args.selected
  const action: PresentAction =
    args.action === 'select' && chosen.length === 0 && comment ? 'reject' : args.action
  const titles = chosen
    .map((id) => request.items.find((item, index) => presentItemId(item, index) === id))
    .filter((item): item is TuiPresentItem => Boolean(item))
    .map((item) => item.title ?? item.filename ?? item.id ?? '')
    .filter((title) => title !== '')
  return JSON.stringify({
    action,
    mode,
    layout: request.layout,
    selected: chosen,
    titles,
    comment: comment || undefined,
  })
}
