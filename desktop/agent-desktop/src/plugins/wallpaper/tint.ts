/**
 * Scrim → tint scaling for wallpaper themes.
 *
 * The core paints the wallpaper inside the chat card (`.chat-bg` + `.chat-scrim`)
 * and lets 背景遮罩 / 弱 · 中 · 强 decide how much of the photo survives the white
 * scrim. A theme paints the photo once on `.desk` and hides those two layers, so
 * before this the control did nothing at all while a theme was on: every theme
 * kept its baked-in wash and the chat page stayed a near-white sheet no matter
 * which strength was picked.
 *
 * The control keeps its core meaning here — how strongly the photo reads through
 * the pane — by scaling the alphas of the theme's own chat tint:
 *
 *   更柔和 (weak)   ×1     the theme's full wash; softest photo
 *   平衡   (mid)    ×0.85  the shipped look, now light enough to see the photo
 *   更清晰 (strong) ×0.62  the photo reads as the page's background
 *
 * Only the chat pane's tint is scaled; the titlebar and sidebar keep the theme's
 * values so the shell still reads as one material.
 */
export type ScrimLevel = 'weak' | 'mid' | 'strong'

export const TINT_SCALE: Record<ScrimLevel, number> = {
  weak: 1,
  mid: 0.85,
  strong: 0.62,
}

/** Unknown/missing values fall back to the app's own default (`mid`). */
export function tintScaleForScrim(scrim: unknown): number {
  return scrim === 'weak' || scrim === 'strong' ? TINT_SCALE[scrim] : TINT_SCALE.mid
}

interface Stop {
  /** The colour as authored, e.g. `rgba(252,249,243)`. */
  color: string
  alpha: number
}

/** Split on commas that are not inside parentheses (colour functions use them). */
function splitTopLevel(value: string): string[] {
  const out: string[] = []
  let depth = 0
  let current = ''
  for (const char of value) {
    if (char === '(') depth += 1
    else if (char === ')') depth -= 1
    if (char === ',' && depth === 0) {
      out.push(current.trim())
      current = ''
      continue
    }
    current += char
  }
  if (current.trim()) out.push(current.trim())
  return out
}

/**
 * The stops of the last `linear-gradient(...)` in a value, or null when the
 * value is not the two-stop vertical gradient the theme data usually is.
 * The frame may stack a texture layer (scanlines, a vignette) before it, so the
 * last gradient is the one painted directly over the photo.
 */
function lastLinearStops(value: string): Stop[] | null {
  const found: string[] = []
  const marker = 'linear-gradient('
  let from = 0
  for (;;) {
    const start = value.indexOf(marker, from)
    if (start < 0) break
    let depth = 0
    let end = -1
    for (let i = start + marker.length - 1; i < value.length; i += 1) {
      if (value[i] === '(') depth += 1
      else if (value[i] === ')') {
        depth -= 1
        if (depth === 0) {
          end = i
          break
        }
      }
    }
    if (end < 0) break
    found.push(value.slice(start + marker.length, end))
    from = end + 1
  }
  const inner = found.at(-1)
  if (inner === undefined) return null
  const parts = splitTopLevel(inner)
  if (parts.length !== 3 || !/^-?[\d.]+deg$/.test(parts[0])) return null
  const stops: Stop[] = []
  for (const part of parts.slice(1)) {
    const match = /^(rgba?\(([^()]*)\))(?:\s+[\d.]+%?)?$/.exec(part)
    if (!match) return null
    const numbers = match[2]
      .split(/[,/\s]+/)
      .map((n) => n.trim())
      .filter(Boolean)
    if (numbers.length !== 4) return null
    const alpha = Number.parseFloat(numbers[3])
    if (!Number.isFinite(alpha)) return null
    stops.push({ color: `${numbers[0]}, ${numbers[1]}, ${numbers[2]}`, alpha })
  }
  return stops
}

/**
 * The chat pane's tint, expressed as what it must ADD on top of the frame wash
 * that `.desk` already paints underneath it.
 *
 * Theme data authors each pane's gradient as if it were the pane's total wash,
 * but a translucent pane composites over `.desk`'s frame gradient, so the two
 * washes multiply: paper's `.78` over a `.55` frame leaves the photo at ~6%
 * instead of the documented ~22%, and the chat page reads as a white sheet
 * covering the wallpaper. Solving `1-(1-f)(1-t) = target` for `t` restores the
 * authored value; a target at or below the frame simply adds nothing.
 *
 * Any structure the parser does not recognise falls back to the tint as given.
 */
export function deltaTint(frame: string, chat: string): string {
  const frameStops = lastLinearStops(frame)
  const chatStops = lastLinearStops(chat)
  if (!frameStops || !chatStops || frameStops.length !== chatStops.length) return chat
  const stops = chatStops.map((stop, index) => {
    const under = frameStops[index].alpha
    const target = Math.min(1, Math.max(0, stop.alpha))
    const extra = under >= 1 ? 0 : Math.min(1, Math.max(0, (target - under) / (1 - under)))
    return `rgba(${stop.color}, ${Number(extra.toFixed(3))})`
  })
  return `linear-gradient(180deg, ${stops.join(', ')})`
}

const COLOR_FN = /rgba?\(([^()]*)\)/gi

/**
 * Multiply every translucent colour's alpha in a CSS value by `factor`.
 * Opaque `rgb(r, g, b)` triples and non-colour text pass through untouched.
 */
export function scaleTintAlpha(css: string, factor: number): string {
  if (!(factor > 0) || factor >= 1) return css
  return css.replace(COLOR_FN, (whole, inner: string) => {
    const parts = inner
      .split(/[,/\s]+/)
      .map((part) => part.trim())
      .filter(Boolean)
    if (parts.length !== 4) return whole
    const alpha = Number.parseFloat(parts[3])
    if (!Number.isFinite(alpha)) return whole
    const next = Math.min(1, Math.max(0, alpha * factor))
    return `rgba(${parts[0]}, ${parts[1]}, ${parts[2]}, ${Number(next.toFixed(3))})`
  })
}
