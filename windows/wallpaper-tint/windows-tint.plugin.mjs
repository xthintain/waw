/**
 * windows-tint — a Windows-only companion plugin for the wallpaper theme.
 *
 * WHY THIS EXISTS OUTSIDE THE SHARED THEME CODE
 * The wallpaper theme paints the photo once on `.desk` with a frame wash, then
 * each pane lays its own tint on top. A pane is translucent, so the two washes
 * multiply: paper's `.78` over its own `.55` frame leaves the wallpaper at ~6%
 * in the chat page, which reads as a white sheet covering it. Fixing that in
 * `desktop/agent-desktop/src/plugins/wallpaper/*` changes the theme for every
 * platform, including the Linux build this repo ships — so the fix lives here
 * instead, as a plugin that only ever runs where it was installed.
 *
 * WHAT IT DOES
 * Once per tick it reads the composed plugin stylesheet (`#waw-plugin-css`),
 * takes the wallpaper theme's frame wash (`.desk`) and chat pane tint
 * (`.desk .chat-page`), and registers its own later rule carrying the
 * chat pane's tint expressed as the DELTA on top of the frame:
 *
 *     t = (target - frame) / (1 - frame)      target = theme tint × scrim scale
 *
 * `背景遮罩` (更柔和 / 平衡 / 更清晰) scales the target, so the control that the
 * core scrim used to drive still decides how much wallpaper shows. Header,
 * sidebar, focus stage and every theme value stay exactly as the theme wrote
 * them.
 *
 * FAILURE MODE
 * The injected sheet is parsed, not imported: if the shared theme code ever
 * changes its selectors or structure, `computeCss` returns '' and the plugin
 * removes its rule — the shell falls back to the stock rendering, never worse.
 * `window.__wawWinTint` carries what was applied, for debugging.
 *
 * The module top level must stay Node-safe: tui-host evaluates the same file
 * with `capabilities.ui === false`, where the factory returns immediately.
 */

const CSS_KEY = 'win-chat-tint'
const SHEET_ID = 'waw-plugin-css'
const TICK_MS = 2000
/** Seconds of wall-clock the theme sheet may need after boot. */
const FIRST_RETRY_MS = 1200

/** 更柔和 keeps the theme's full wash; the others let more photo through. */
const SCRIM_SCALE = { weak: 1, mid: 0.85, strong: 0.62 }

const SECTION_MARKER = /\/\*\s*[A-Za-z0-9_$.-]+:[A-Za-z0-9_$.-]+\s*\*\//g

const clamp01 = (value) => Math.min(1, Math.max(0, value))
const round3 = (value) => Number(value.toFixed(3))

export function scrimScale(scrim) {
  return Object.prototype.hasOwnProperty.call(SCRIM_SCALE, scrim)
    ? SCRIM_SCALE[scrim]
    : SCRIM_SCALE.mid
}

/** Split on commas outside parentheses (colour functions contain them). */
function splitTopLevel(value) {
  const out = []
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
 * value is not the two-stop vertical gradient the theme data is. A frame may
 * stack a texture layer (scanlines, a vignette) before the colour layer, so the
 * last gradient is the one painted directly over the photo.
 */
function lastLinearStops(value) {
  const marker = 'linear-gradient('
  const found = []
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
  const stops = []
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
 * The chat pane tint as the increment over the frame wash, or null when either
 * gradient is not the shape this plugin can reason about.
 */
export function deltaTint(frame, chat, factor = 1) {
  const frameStops = lastLinearStops(frame)
  const chatStops = lastLinearStops(chat)
  if (!frameStops || !chatStops || frameStops.length !== chatStops.length) return null
  const stops = chatStops.map((stop, index) => {
    const under = clamp01(frameStops[index].alpha)
    const target = clamp01(stop.alpha * factor)
    const extra = under >= 1 ? 0 : clamp01((target - under) / (1 - under))
    return `rgba(${stop.color}, ${round3(extra)})`
  })
  return `linear-gradient(180deg, ${stops.join(', ')})`
}

/** The text of one section of the composed sheet, found by its `plugin:key` marker. */
function sectionOf(sheetText, key) {
  SECTION_MARKER.lastIndex = 0
  let match
  let start = -1
  while ((match = SECTION_MARKER.exec(sheetText))) {
    if (match[0].includes(`:${key}`)) {
      start = match.index + match[0].length
      break
    }
  }
  if (start < 0) return null
  SECTION_MARKER.lastIndex = start
  const next = SECTION_MARKER.exec(sheetText)
  return sheetText.slice(start, next ? next.index : sheetText.length)
}

/** One declaration out of a rule block, or null. */
function declaration(block, property) {
  if (!block) return null
  const match = new RegExp(`${property}\\s*:\\s*([^;]+);`).exec(block)
  return match ? match[1].trim() : null
}

/**
 * The stylesheet this plugin should own for the given sheet text and scrim.
 * Empty string = no theme active (or an unexpected shape) → own no rule.
 */
export function computeCss(sheetText, scrim) {
  if (typeof sheetText !== 'string' || !sheetText) return ''
  const chrome = sectionOf(sheetText, 'wallpaper-theme-chrome')
  if (!chrome) return ''
  const deskRule = /\.desk\s*\{([^}]*)\}/.exec(chrome)
  const pageRule = /\.desk \.chat-page\s*\{([^}]*)\}/.exec(chrome)
  const frame = declaration(deskRule && deskRule[1], 'background-image')
  const chat = declaration(pageRule && pageRule[1], 'background-image')
  if (!frame || !chat) return ''
  const tint = deltaTint(frame, chat, scrimScale(scrim))
  if (!tint) return ''
  return [
    '/* windows-tint: the chat pane adds only what the desk frame does not already wash */',
    `.desk .chat-page { background-image: ${tint} !important; }`,
    '',
  ].join('\n')
}

export default async function windowsTint(api) {
  const caps = api.capabilities ?? {}
  // Host half (tools/modules/servers) and anything without the CSS handle: the
  // same file is evaluated there, and there is no stylesheet to steer.
  if (!caps.ui || typeof document === 'undefined' || !api.css?.set) return () => {}

  let applied = ''
  let timer = null
  let retry = null

  function tick() {
    const sheet = document.getElementById(SHEET_ID)
    const scrim = api.backgrounds?.current?.()?.scrim
    const css = computeCss(sheet?.textContent ?? '', scrim)
    if (css !== applied) {
      applied = css
      if (css) api.css.set(CSS_KEY, css)
      else api.css.remove(CSS_KEY)
    }
    if (typeof window !== 'undefined') {
      window.__wawWinTint = { css, scrim: scrim ?? 'mid' }
    }
  }

  tick()
  // The wallpaper plugin re-injects its sheet on its own poll; one retry covers
  // the boot race where this plugin mounts first.
  retry = setTimeout(tick, FIRST_RETRY_MS)
  timer = setInterval(tick, TICK_MS)
  const onStorage = () => tick()
  window.addEventListener('storage', onStorage)

  return () => {
    clearInterval(timer)
    clearTimeout(retry)
    window.removeEventListener('storage', onStorage)
    api.css?.remove?.(CSS_KEY)
    delete window.__wawWinTint
  }
}
