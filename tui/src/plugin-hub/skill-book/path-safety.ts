/**
 * Filename rules shared by the archive reader and the skill installer.
 *
 * A skill archive is attacker-controlled input. Check every path segment before
 * it reaches the filesystem, so Win32 normalization cannot turn a segment into a
 * parent traversal (`.. `), a different name (`foo.`), an alternate data stream
 * (`a:b`) or a reserved device (`NUL.txt`).
 */
/** Does the string contain a control character or NUL? */
export function hasControlChars(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i)
    if (code < 0x20 || code === 0x7f) return true
  }
  return false
}
const WIN_RESERVED_DEVICE = /^(?:CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])$/

/** Does Windows treat this name (with or without an extension) as a device? */
export function isReservedWindowsDeviceName(name: string): boolean {
  const stem = name.split('.')[0]!.replace(/ +$/, '').toUpperCase()
  return WIN_RESERVED_DEVICE.test(stem)
}

/** Why `segment` is unsafe, or null when it is an ordinary path segment. */
export function unsafeArchiveSegmentReason(segment: string): string | null {
  if (!segment) return 'empty segment'
  if (segment === '.' || segment === '..') return 'dot segment'
  if (hasControlChars(segment)) return 'control character'
  if (segment.includes(':')) return 'colon'
  if (/[ .]$/.test(segment)) return 'trailing dot or space'
  if (isReservedWindowsDeviceName(segment)) return 'reserved device name'
  return null
}

/** First unsafe segment in a relative path, or null when all are safe. */
export function validateRelativeSegments(segments: readonly string[]): string | null {
  for (const segment of segments) {
    const reason = unsafeArchiveSegmentReason(segment)
    if (reason) return reason
  }
  return null
}
