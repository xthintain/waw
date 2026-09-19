import { Box, Text } from 'ink'
import { theme } from '../theme.js'
import { normalizeAssistantMarkdown } from '../lib/normalize-markdown.js'
import type { StreamBlock, ToolStatus } from '../ui-state/model.js'

const toolColor: Record<ToolStatus, string> = {
  run: theme.warn,
  done: theme.ok,
  err: theme.err,
}

const toolGlyph: Record<ToolStatus, string> = {
  run: '● ◐',
  done: '●',
  err: '●',
}

function Tool({ b }: { b: Extract<StreamBlock, { kind: 'tool' }> }) {
  const c = toolColor[b.status]
  return (
    <Box>
      <Text color={c}>{toolGlyph[b.status]} </Text>
      <Text color={theme.tool} bold>
        {b.name}
      </Text>
      <Text color={theme.dim}>
        {' '}
        {b.status === 'run' ? `running · ${b.duration ?? ''}` : `${b.status} · ${b.duration ?? ''}`}
      </Text>
    </Box>
  )
}

/** Drop the first `top` and last `bottom` lines of a multi-line block's text. */
function clipText(s: string, top: number, bottom: number): string {
  const lines = s.split('\n')
  const start = Math.min(top, lines.length)
  const end = Math.max(start, Math.min(lines.length, lines.length - bottom))
  return lines.slice(start, end).join('\n')
}

/** Linear interpolation between two `#rrggbb` colors. */
function lerpColor(a: string, b: string, t: number): string {
  const pa = [1, 3, 5].map((i) => parseInt(a.slice(i, i + 2), 16))
  const pb = [1, 3, 5].map((i) => parseInt(b.slice(i, i + 2), 16))
  const mix = pa.map((v, i) => Math.round(v + (pb[i]! - v) * t))
  return '#' + mix.map((v) => v.toString(16).padStart(2, '0')).join('')
}

/**
 * Strip common markdown markers so the terminal reads clean prose instead of
 * raw syntax. Applied to `text`/`thinking` block bodies at render time; the
 * accumulated streamed text is normalized as a whole, so a marker split across
 * token chunks still resolves. Handles fenced/inline code, links/images,
 * bold/italic, headings, blockquotes, thematic breaks, list bullets, and
 * strikethrough.
 */
export function normalizeMarkdown(s: string): string {
  return (
    s
      // Fenced code blocks ```lang\n...``` / ~~~lang\n...~~~ -> inner text.
      .replace(/```[^\n]*\n([\s\S]*?)```/g, (_m, c: string) => c.replace(/\n$/, ''))
      .replace(/~~~[^\n]*\n([\s\S]*?)~~~/g, (_m, c: string) => c.replace(/\n$/, ''))
      // Inline code `code`.
      .replace(/`([^`]+)`/g, '$1')
      // Images ![alt](url) -> alt; links [text](url) -> text.
      .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
      .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
      // Strikethrough ~~x~~.
      .replace(/~~([^~]+)~~/g, '$1')
      // Bold / italic emphasis (non-greedy inner, not mid-word residue).
      .replace(/\*\*([^*]+)\*\*/g, '$1')
      .replace(/__([^_]+)__/g, '$1')
      .replace(/(^|[^*])\*([^*]+)\*(?!\*)/g, '$1$2')
      .replace(/(^|[^_])_([^_]+)_(?!_)/g, '$1$2')
      // Heading markers at line start and their trailing hashes.
      .replace(/^#{1,6}\s+/gm, '')
      .replace(/[ \t]+#+\s*$/gm, '')
      // Blockquote markers.
      .replace(/^>\s?/gm, '')
      // Thematic break lines.
      .replace(/^\s*([-*_])\1{2,}\s*$/gm, '')
      // List bullets (unordered + ordered).
      .replace(/^\s*[-*+]\s+/gm, '')
      .replace(/^\s*\d{1,3}[.)]\s+/gm, '')
  )
}

/**
 * The label's rolling ramp — accent → sky → think → accent, sampled at `STEPS`
 * colors so a word reads as a smooth gradient instead of three hard bands.
 * Built once; the frame `phase` simply rotates which sample each letter shows.
 */
const STEPS = 12
const RAMP: string[] = (() => {
  const stops = [theme.accent, theme.tool, theme.think] as const
  const per = STEPS / stops.length
  const out: string[] = []
  for (let s = 0; s < stops.length; s++) {
    const a = stops[s]!
    const b = stops[(s + 1) % stops.length]!
    for (let k = 0; k < per; k++) out.push(lerpColor(a, b, k / per))
  }
  return out
})()

/**
 * Pure: the ramp color for the letter at `i` of a `len`-letter word at frame
 * `phase`. Advancing the phase shifts every letter one ramp step, so the
 * gradient appears to flow across the label while the agent is working.
 */
export function gradientColor(i: number, len: number, phase: number): string {
  const t = len <= 1 ? 0 : i / (len - 1)
  const idx = (Math.round(t * (RAMP.length - 1)) + phase) % RAMP.length
  return RAMP[idx]!
}

/** Render `text` as a per-letter colored gradient (bold, like the static label). */
function gradientText(text: string, phase: number) {
  const len = text.length
  if (len === 0) return null
  return (
    <Text>
      {[...text].map((ch, i) => (
        <Text key={i} color={gradientColor(i, len, phase)} bold>
          {ch}
        </Text>
      ))}
    </Text>
  )
}

function Line({
  b,
  clipTop = 0,
  clipBottom = 0,
  phase = 0,
  animateOpen = false,
}: {
  b: StreamBlock
  clipTop?: number
  clipBottom?: number
  phase?: number
  animateOpen?: boolean
}) {
  switch (b.kind) {
    case 'user':
      return (
        <Box>
          <Text color={theme.accent}>❯ </Text>
          <Text color={theme.ink} bold backgroundColor={theme.userband}>
            {b.text}
          </Text>
        </Box>
      )
    case 'open':
      return (
        <Text color={theme.accent}>
          ╭─◈─{' '}
          {animateOpen ? (
            gradientText(b.label, phase)
          ) : (
            <Text color={theme.accent} bold>
              {b.label}
            </Text>
          )}{' '}
          <Text color={theme.line}>────────────</Text>
        </Text>
      )
    case 'thinking':
      return (
        <Text color={theme.think}>
          ✻ {clipText(normalizeMarkdown(normalizeAssistantMarkdown(b.text)), clipTop, clipBottom)}
        </Text>
      )
    case 'text':
      return (
        <Text color={theme.ink}>
          {clipText(normalizeMarkdown(normalizeAssistantMarkdown(b.text)), clipTop, clipBottom)}
        </Text>
      )
    case 'tool':
      return <Tool b={b} />
    case 'close': {
      // A live close is the synthetic "working" bottom edge of an open turn;
      // the feed's own close closes the frame on a static `done`.
      const label = b.live ? 'working' : (b.label ?? 'done')
      return (
        <Text color={theme.accent}>
          ╰─◈─{' '}
          {b.live ? (
            <Text color={theme.accent} bold>
              {gradientText(label, phase)}
              <Text color={theme.dim}> …</Text>
            </Text>
          ) : (
            <Text color={theme.accent} bold>
              {label}
            </Text>
          )}
        </Text>
      )
    }
    case 'meta':
      return <Text color={theme.dim}>{b.text}</Text>
  }
}

/**
 * The living stream — one rendered line per block, bounded to the viewport.
 * While `running`, the last `open` block (the still-open turn) gets the rolling
 * gradient label; earlier turns' open corners already have a close and stay
 * static. `phase` is the frame counter from the App's ticker.
 */
export function Stream({
  blocks,
  clipTop = 0,
  clipBottom = 0,
  running = false,
  phase = 0,
}: {
  blocks: StreamBlock[]
  clipTop?: number
  clipBottom?: number
  running?: boolean
  phase?: number
}) {
  // Only the last `open` block is the active (still-running) turn's frame.
  let activeOpen = -1
  for (let i = 0; i < blocks.length; i++) if (blocks[i]!.kind === 'open') activeOpen = i
  return (
    <Box flexDirection="column">
      {blocks.map((b, i) => (
        <Box key={i} paddingX={1}>
          <Line
            b={b}
            clipTop={i === 0 ? clipTop : 0}
            clipBottom={i === blocks.length - 1 ? clipBottom : 0}
            phase={phase}
            animateOpen={running && i === activeOpen}
          />
        </Box>
      ))}
    </Box>
  )
}

/** Number of terminal rows a block occupies (text may contain `\n`s). */
export function blockLines(b: StreamBlock): number {
  switch (b.kind) {
    case 'thinking':
    case 'text':
      return b.text ? b.text.split('\n').length : 0
    default:
      return 1
  }
}

export interface FitResult {
  blocks: StreamBlock[]
  clipTop: number
  clipBottom: number
}

/**
 * Select the suffix of blocks that fits `budget` rows again, anchoring the
 * newest content at the bottom. `scroll` browses upward (a line offset from the
 * bottom). When a single block is taller than the window its top lines are
 * dropped (clipTop) and, when scrolled, its tail lines too (clipBottom), so the
 * stream never overflows the pinned footer.
 */
export function fitStream(blocks: StreamBlock[], budget: number, scroll = 0): FitResult {
  const n = blocks.length
  if (n === 0 || budget <= 0) return { blocks: [], clipTop: 0, clipBottom: 0 }
  const heights = blocks.map(blockLines)
  const total = heights.reduce((a, b) => a + b, 0)
  const maxScroll = Math.max(0, total - budget)
  const s = Math.min(Math.max(0, scroll), maxScroll)
  const bottom = total - s
  const top = Math.max(0, bottom - budget)

  let acc = 0
  let start = 0
  let clipTop = 0
  for (let i = 0; i < n; i++) {
    const h = heights[i]!
    if (acc + h > top) {
      start = i
      clipTop = Math.max(0, top - acc)
      break
    }
    acc += h
  }

  acc = 0
  let end = n - 1
  let clipBottom = 0
  for (let i = start; i < n; i++) {
    const h = heights[i]!
    acc += h
    if (acc >= bottom) {
      end = i
      clipBottom = Math.max(0, acc - bottom)
      break
    }
  }

  return { blocks: blocks.slice(start, end + 1), clipTop, clipBottom }
}
