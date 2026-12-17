// PowerShell -EncodedCommand detection and strict UTF-16LE Base64 decoding.

/** `-EncodedCommand` and every abbreviation PowerShell accepts (`-e`, `-ec`, `-enc`, …). */
const PWSH_ENCODED_FLAG = /^-(encodedcommand|encoded|encode|encod|enco|enc|ec|e)$/

export interface PwshEncodedLookup {
  found: boolean
  value?: string
  malformed?: boolean
}

export function findPwshEncodedCommand(tokens: string[], stopAt: number): PwshEncodedLookup {
  const limit = stopAt >= 0 ? stopAt : tokens.length
  for (let i = 1; i < limit; i++) {
    const raw = tokens[i]!.replace(/^["']|["']$/g, '')
    const colon = raw.indexOf(':')
    const flagRaw = (colon >= 0 ? raw.slice(0, colon) : raw).toLowerCase()
    if (!PWSH_ENCODED_FLAG.test(flagRaw)) continue
    if (colon >= 0) {
      const value = raw.slice(colon + 1)
      return value ? { found: true, value } : { found: true, malformed: true }
    }
    const next = tokens[i + 1]
    if (!next) return { found: true, malformed: true }
    const value = next.replace(/^["']|["']$/g, '')
    return value ? { found: true, value } : { found: true, malformed: true }
  }
  return { found: false }
}

/** Decode PowerShell's UTF-16LE Base64 script. Null means "cannot trust this blob". */
export function decodePwshEncodedCommand(value: string): string | null {
  const compact = value.replace(/\s+/g, '')
  if (!compact || compact.length % 4 !== 0) return null
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(compact)) return null
  try {
    const buf = Buffer.from(compact, 'base64')
    if (buf.length === 0 || buf.length % 2 !== 0) return null
    const text = buf.toString('utf16le')
    if (text.includes('\uFFFD') || text.includes('\u0000')) return null
    // eslint-disable-next-line no-control-regex -- rejecting control bytes IS the point
    if (/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/.test(text)) return null
    return text
  } catch {
    return null
  }
}
