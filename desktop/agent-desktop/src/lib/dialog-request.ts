/**
 * App-owned replacement for `window.prompt` / `window.confirm`.
 *
 * The browser dialogs pause the whole webview, ignore the shell's theme and
 * cannot be styled; the desktop shell draws these requests itself instead.
 * Callers await the answer, so the call sites stay as direct as they were.
 *
 * One request is visible at a time. A request raised while another is open
 * waits in `queue` — the modal blocks the UI, but a stray second call must not
 * drop its promise.
 */

export type DialogRequest =
  | {
      id: number
      kind: 'confirm'
      title: string
      body?: string
      confirmLabel: string
      cancelLabel: string
      danger?: boolean
      resolve: (ok: boolean) => void
    }
  | {
      id: number
      kind: 'prompt'
      title: string
      body?: string
      value: string
      placeholder?: string
      confirmLabel: string
      cancelLabel: string
      resolve: (value: string | null) => void
    }

type Listener = () => void

let nextId = 1
let current: DialogRequest | null = null
const queue: DialogRequest[] = []
const listeners = new Set<Listener>()

function emit(): void {
  for (const listener of listeners) listener()
}

function push(request: DialogRequest): void {
  if (current) {
    queue.push(request)
    return
  }
  current = request
  emit()
}

export function subscribeDialogRequests(listener: Listener): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export function getDialogRequest(): DialogRequest | null {
  return current
}

export function confirmRequest(options: {
  title: string
  body?: string
  confirmLabel?: string
  cancelLabel?: string
  danger?: boolean
}): Promise<boolean> {
  return new Promise((resolve) => {
    push({
      id: nextId++,
      kind: 'confirm',
      title: options.title,
      body: options.body,
      confirmLabel: options.confirmLabel ?? '确定',
      cancelLabel: options.cancelLabel ?? '取消',
      danger: options.danger,
      resolve,
    })
  })
}

/** Resolves to the entered text, or `null` when the user cancels. */
export function promptRequest(options: {
  title: string
  body?: string
  value?: string
  placeholder?: string
  confirmLabel?: string
  cancelLabel?: string
}): Promise<string | null> {
  return new Promise((resolve) => {
    push({
      id: nextId++,
      kind: 'prompt',
      title: options.title,
      body: options.body,
      value: options.value ?? '',
      placeholder: options.placeholder,
      confirmLabel: options.confirmLabel ?? '确定',
      cancelLabel: options.cancelLabel ?? '取消',
      resolve,
    })
  })
}

/** Answer the visible request; the component calls this for its buttons/keys. */
export function resolveDialog(result: boolean | string | null): void {
  const request = current
  if (!request) return
  current = queue.shift() ?? null
  if (request.kind === 'confirm') request.resolve(result === true)
  else request.resolve(typeof result === 'string' ? result : null)
  emit()
}
