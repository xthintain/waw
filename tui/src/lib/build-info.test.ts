import { describe, expect, it } from 'vitest'
import { mkdtempSync, writeFileSync, utimesSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { buildStamp } from './build-info.js'

describe('buildStamp', () => {
  it('formats the entry file mtime as MM-DD HH:mm', () => {
    const file = join(mkdtempSync(join(tmpdir(), 'tui-build-')), 'cli.js')
    writeFileSync(file, '// x')
    const when = new Date(2026, 8, 15, 10, 51) // 09-15 10:51 local
    utimesSync(file, when, when)
    expect(buildStamp(file)).toBe('09-15 10:51')
  })

  it('returns null when the entry is unknown (no crash on a missing file)', () => {
    expect(buildStamp(join(tmpdir(), 'definitely-missing-entry.js'))).toBeNull()
    expect(buildStamp('')).toBeNull()
  })
})
