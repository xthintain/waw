import { statSync } from 'node:fs'

/**
 * WHEN the running build was produced, as `MM-DD HH:mm` — read from the entry
 * module's mtime (one stat at boot, never per frame).
 *
 * Why: the CLI runs from `dist/`, so a long-lived process keeps serving the code
 * it started with. Twice while iterating we chased "my change isn't there" that
 * was really "the running process predates the build". Surfacing the stamp makes
 * that self-evident (`/help`, and the first-run template).
 */
export function buildStamp(entry: string | undefined = process.argv[1]): string | null {
  if (!entry) return null
  try {
    const d = statSync(entry).mtime
    const p = (n: number) => String(n).padStart(2, '0')
    return `${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`
  } catch {
    return null
  }
}
