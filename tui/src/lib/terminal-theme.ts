/**
 * Ask the terminal what its background is, so the app can pick a palette that
 * reads on it.
 *
 * WHY ASK. The TUI does not paint its own background — it draws over the
 * terminal's. A palette tuned for near-black is unreadable on near-white (the
 * shipped `ink` measured 1.16:1 against a light kitty), and there is no way to
 * know which one to draw for without looking. `COLORFGBG` is set by some
 * terminals but is not reliable (and usually absent in kitty); the portable
 * answer is the OSC 11 query, which every modern terminal answers.
 *
 * THE RULE THIS MUST NOT BREAK: a terminal that does not answer may not HANG
 * the app or spew the reply into the screen. So the query is bounded by a short
 * deadline, the reply is stripped from stdin before Ink sees it, and anything
 * unexpected leaves the caller on its current variant. Detection is a nicety;
 * the app has to start either way.
 *
 * The pure parts (`parseOsc11`, `modeForBackground`, `relativeLuminance`) live
 * here with the I/O so the decision is testable without a terminal.
 */

/** How long to wait for the terminal's answer before assuming it has none. */
export const THEME_QUERY_TIMEOUT_MS = 120

/** Ask the terminal for its background colour (OSC 11). */
export const OSC11_QUERY = '\u001b]11;?\u0007'

export type Rgb = { r: number; g: number; b: number }

/**
 * Parse an OSC 11 reply.
 *
 * Two shapes are in the wild and both must work:
 *   `ESC ] 11 ; rgb:RRRR/GGGG/BBBB ST`   (xterm, kitty: 4 hex digits per channel)
 *   `ESC ] 11 ; #RRGGBB ST`              (some VTEs and multiplexers)
 * The terminator is BEL or ST. Anything else returns null rather than guessing.
 */
export function parseOsc11(input: string): Rgb | null {
  // eslint-disable-next-line no-control-regex -- matching the control byte is the point
  const rgb = /\u001b\]11;rgb:([0-9a-fA-F]{1,4})\/([0-9a-fA-F]{1,4})\/([0-9a-fA-F]{1,4})/.exec(
    input,
  )
  if (rgb) {
    // Channels may be 1–4 hex digits; scale by the width actually given.
    const scale = (s: string): number => {
      const max = 16 ** s.length - 1
      return Math.round((parseInt(s, 16) / max) * 255)
    }
    return { r: scale(rgb[1]!), g: scale(rgb[2]!), b: scale(rgb[3]!) }
  }
  // eslint-disable-next-line no-control-regex -- matching the control byte is the point
  const hex = /\u001b\]11;#([0-9a-fA-F]{6})/.exec(input)
  if (hex) {
    const v = parseInt(hex[1]!, 16)
    return { r: (v >> 16) & 0xff, g: (v >> 8) & 0xff, b: v & 0xff }
  }
  return null
}

/** WCAG relative luminance — the numbers the contrast ratios are computed from. */
export function relativeLuminance({ r, g, b }: Rgb): number {
  const channel = (c: number): number => {
    const s = c / 255
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4
  }
  return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b)
}

/**
 * Which variant a background calls for.
 *
 * The threshold is 0.18, not 0.5: a mid-grey like `#767676` (L≈0.18) is already
 * far too light for pale ink, so the switch happens well before the midpoint.
 */
export function modeForBackground(bg: Rgb | null): 'dark' | 'light' {
  if (!bg) return 'dark'
  return relativeLuminance(bg) > 0.18 ? 'light' : 'dark'
}

/**
 * Ask the terminal, or give up.
 *
 * Resolves with the background when the terminal answers in time, and `null`
 * otherwise (no TTY, no answer, a piped stdin, a multiplexer that swallows the
 * query). Never rejects, never throws.
 */
export function queryBackground(
  streams: {
    stdin?: NodeJS.ReadStream
    stdout?: NodeJS.WriteStream
    timeoutMs?: number
  } = {},
): Promise<Rgb | null> {
  const { stdin, stdout, timeoutMs = THEME_QUERY_TIMEOUT_MS } = streams
  if (!stdin || !stdout) return Promise.resolve(null)
  // No TTY (a pipe, a test harness, a redirect): nothing will answer, and
  // attaching a listener would only steal the first keystrokes of a real user.
  if (!stdin.isTTY || !stdout.isTTY) return Promise.resolve(null)

  // RAW MODE IS PART OF THE CONTRACT, not a detail of the query. In cooked mode
  // the terminal ECHOES what the program reads from it — and what it reads here
  // is the reply to our own query — so the answer was painted onto the screen
  // as `^[]11;rgb:...^G` before Ink ever drew a frame. Raw mode both suppresses
  // the echo and delivers the reply as one readable chunk. Restored on every
  // exit path; Ink sets it for itself once we are done.
  const restoreRaw = (): void => {
    try {
      stdin.setRawMode?.(false)
    } catch {
      /* already gone */
    }
  }

  return new Promise<Rgb | null>((resolve) => {
    let done = false
    const finish = (value: Rgb | null): void => {
      if (done) return
      done = true
      clearTimeout(timer)
      stdin.removeListener('data', onData)
      restoreRaw()
      // The reply is consumed here; hand back anything the user typed in the
      // same read so a fast typist does not lose a character.
      if (leftover) stdin.unshift(Buffer.from(leftover, 'utf8'))
      resolve(value)
    }
    let leftover = ''
    const onData = (chunk: Buffer | string): void => {
      const text = typeof chunk === 'string' ? chunk : chunk.toString('utf8')
      const parsed = parseOsc11(text)
      if (parsed) {
        finish(parsed)
        return
      }
      // Not (yet) an OSC 11 reply. Escape sequences arrive one chunk at a time;
      // keep waiting only while this looks like the beginning of our reply, and
      // otherwise treat it as user input for Ink.
      if (text.startsWith('\u001b]') || text.startsWith('\u001b')) {
        leftover += text
      } else {
        leftover += text
        finish(null)
      }
    }
    const timer = setTimeout(() => finish(null), timeoutMs)
    timer.unref?.()
    // Only now: a listener attached before raw mode would receive the echoed
    // reply AND Ink would later see it as keystrokes.
    try {
      stdin.setRawMode?.(true)
    } catch {
      /* not a real TTY after all — the deadline still releases us */
    }
    stdin.on('data', onData)
    stdout.write(OSC11_QUERY)
  })
}
