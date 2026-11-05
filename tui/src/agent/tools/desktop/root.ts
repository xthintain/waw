/**
 * A desktop tool's workspace root.
 *
 * Usually a function: the root belongs to the CONVERSATION (its bound project),
 * and has to be read at call time — a tool call carries the session, and two
 * conversations in different projects run against different directories.
 */
export type DesktopRoot = string | ((sessionId?: string | null) => string)

export function resolveDesktopRoot(root: DesktopRoot, sessionId?: string | null): string {
  return typeof root === 'function' ? root(sessionId) : root
}
