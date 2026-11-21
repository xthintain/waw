/**
 * Mermaid rendering shared by the transcript fence (`main/MermaidBlock.tsx`)
 * and the `ui::present` gallery.
 *
 * `mermaid` is a large dependency and only a fraction of turns draw a diagram,
 * so it stays behind a dynamic import: the transcript shell must not pay for it
 * on every start. Rendering is best-effort — the caller falls back to the
 * source block, because a diagram that cannot be drawn must still be readable.
 *
 * The theme is read at render time rather than at module load: the shell's
 * light/dark switch does not reload the page, and a neutral-theme diagram on a
 * dark wallpaper is unreadable. `securityLevel: 'strict'` keeps model-supplied
 * labels from injecting markup into the chat.
 */

let sequence = 0

export type MermaidTheme = 'neutral' | 'dark'

/** React-markdown hands the fence's language down as `className`. */
export function isMermaidFence(className: unknown): boolean {
  return typeof className === 'string' && className.includes('language-mermaid')
}

export function currentMermaidTheme(root?: Element | null): MermaidTheme {
  const host = root ?? (typeof document === 'undefined' ? null : document.documentElement)
  return host?.getAttribute('data-theme') === 'dark' ? 'dark' : 'neutral'
}

/** SVG for a diagram, or `null` when mermaid rejects the source. */
export async function renderMermaidSvg(
  source: string,
  theme: MermaidTheme = currentMermaidTheme(),
): Promise<string | null> {
  const text = source.trim()
  if (!text) return null
  try {
    const mermaid = (await import('mermaid')).default
    mermaid.initialize({ startOnLoad: false, securityLevel: 'strict', theme })
    sequence += 1
    const { svg } = await mermaid.render(`waw-desktop-mermaid-${sequence}`, text)
    return svg
  } catch {
    return null
  }
}
