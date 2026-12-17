// URL validation for web::fetch — scheme allowlist + SSRF host blocking.

export type FetchUrlCheck = { ok: true; url: string } | { ok: false; error: string }

// eslint-disable-next-line no-control-regex -- rejecting control bytes IS the point
const CONTROL_CHARS = /[\u0000-\u001F\u007F]/

function parseIpv4Part(part: string): number | null {
  if (!part) return null
  if (/^0x[0-9a-f]+$/i.test(part)) {
    const value = Number.parseInt(part.slice(2), 16)
    return Number.isFinite(value) ? value : null
  }
  if (/^0[0-7]+$/.test(part)) {
    const value = Number.parseInt(part, 8)
    return Number.isFinite(value) ? value : null
  }
  if (/^\d+$/.test(part)) {
    const value = Number.parseInt(part, 10)
    return Number.isFinite(value) ? value : null
  }
  return null
}

/** Parse decimal/octal/hex IPv4 shorthands (inet_aton rules) into four octets. */
export function parseLooseIpv4(host: string): [number, number, number, number] | null {
  const parts = host.split('.')
  if (parts.length === 0 || parts.length > 4) return null
  const parsed: number[] = []
  for (const part of parts) {
    const value = parseIpv4Part(part)
    if (value === null) return null
    parsed.push(value)
  }
  let value = 0
  for (let i = 0; i < parsed.length; i++) {
    if (i < parsed.length - 1) {
      if (parsed[i]! > 255) return null
      value = value * 256 + parsed[i]!
    } else {
      const shift = 8 * (5 - parsed.length)
      if (parsed[i]! >= 2 ** shift) return null
      value = value * 2 ** shift + parsed[i]!
    }
  }
  value = value >>> 0
  return [
    Math.floor(value / 16777216) & 255,
    Math.floor(value / 65536) & 255,
    Math.floor(value / 256) & 255,
    value % 256,
  ]
}

function parseIpv6Groups(text: string): number[] | null {
  const halves = text.split('::')
  if (halves.length > 2) return null
  const parseList = (part: string, allowIpv4: boolean): number[] | null => {
    if (!part) return []
    const items = part.split(':')
    const out: number[] = []
    for (let i = 0; i < items.length; i++) {
      const item = items[i]!
      if (i === items.length - 1 && allowIpv4 && item.includes('.')) {
        const v4 = parseLooseIpv4(item)
        if (!v4) return null
        out.push((v4[0] << 8) | v4[1], (v4[2] << 8) | v4[3])
        continue
      }
      if (!/^[0-9a-f]{1,4}$/i.test(item)) return null
      out.push(Number.parseInt(item, 16))
    }
    return out
  }
  if (halves.length === 2) {
    const left = parseList(halves[0]!, false)
    const right = parseList(halves[1]!, true)
    if (!left || !right) return null
    const zeros = 8 - left.length - right.length
    if (zeros < 0) return null
    return [...left, ...Array<number>(zeros).fill(0), ...right]
  }
  const all = parseList(text, true)
  if (!all || all.length !== 8) return null
  return all
}

function ipv6Bytes(groups: number[]): number[] {
  const bytes: number[] = []
  for (const group of groups) bytes.push((group >> 8) & 255, group & 255)
  return bytes
}

function isPrivateIpv4(octets: ArrayLike<number>): boolean {
  const a = octets[0] ?? 0
  const b = octets[1] ?? 0
  const c = octets[2] ?? 0
  return (
    a === 0 ||
    a === 10 ||
    a === 127 ||
    (a === 100 && b >= 64 && b <= 127) ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    (a === 192 && b === 0 && c === 0) ||
    (a === 198 && (b === 18 || b === 19)) ||
    a >= 224
  )
}

function isPrivateIpv6(bytes: number[]): boolean {
  const allZero = (start: number, end: number): boolean =>
    bytes.slice(start, end).every((value) => value === 0)
  if (allZero(0, 16)) return true
  if (allZero(0, 15) && bytes[15] === 1) return true
  if ((bytes[0]! & 0xfe) === 0xfc) return true
  if (bytes[0] === 0xfe && (bytes[1]! & 0xc0) === 0x80) return true
  if (bytes[0] === 0xfe && (bytes[1]! & 0xc0) === 0xc0) return true
  if (bytes[0] === 0xff) return true
  if (allZero(0, 10) && bytes[10] === 0xff && bytes[11] === 0xff) {
    return isPrivateIpv4(bytes.slice(12, 16))
  }
  if (
    bytes[0] === 0x00 &&
    bytes[1] === 0x64 &&
    bytes[2] === 0xff &&
    bytes[3] === 0x9b &&
    allZero(4, 12)
  ) {
    return isPrivateIpv4(bytes.slice(12, 16))
  }
  if (allZero(0, 12) && bytes.slice(12, 16).some((value) => value !== 0)) {
    return isPrivateIpv4(bytes.slice(12, 16))
  }
  return false
}

/** True for loopback, private, link-local, metadata and other non-public hosts. */
export function isPrivateHost(hostname: string): boolean {
  let host = hostname.trim().toLowerCase()
  if (host.startsWith('[') && host.endsWith(']')) host = host.slice(1, -1)
  const zone = host.indexOf('%')
  if (zone >= 0) host = host.slice(0, zone)
  while (host.endsWith('.')) host = host.slice(0, -1)
  if (!host) return true
  if (host === 'localhost' || host.endsWith('.localhost')) return true
  if (
    host === 'metadata' ||
    host === 'metadata.google.internal' ||
    host === 'metadata.goog' ||
    host === 'instance-data' ||
    host.endsWith('.internal') ||
    host.endsWith('.local')
  ) {
    return true
  }
  if (host.includes(':')) {
    const groups = parseIpv6Groups(host)
    if (!groups) return true
    return isPrivateIpv6(ipv6Bytes(groups))
  }
  const v4 = parseLooseIpv4(host)
  if (v4) return isPrivateIpv4(v4)
  if (/^[0-9.]+$/.test(host)) return true
  return false
}

export function validateFetchUrl(raw: string, allowPrivate = false): FetchUrlCheck {
  const value = raw.trim()
  if (!value) return { ok: false, error: 'url is required' }
  if (value.startsWith('-')) {
    return { ok: false, error: "fetch rejected: URL must not start with '-'" }
  }
  if (CONTROL_CHARS.test(value)) return { ok: false, error: 'fetch rejected: invalid URL' }
  let parsed: URL
  try {
    parsed = new URL(value)
  } catch {
    return { ok: false, error: 'fetch rejected: invalid URL' }
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return { ok: false, error: 'fetch rejected: only http and https URLs are allowed' }
  }
  if (!allowPrivate && isPrivateHost(parsed.hostname)) {
    return { ok: false, error: 'fetch rejected: private or loopback host is not allowed' }
  }
  return { ok: true, url: value }
}

export function allowPrivateFetchFromEnv(): boolean {
  return process.env.WAW_ALLOW_PRIVATE_FETCH === '1'
}
