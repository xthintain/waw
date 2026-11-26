import { describe, expect, it } from 'vitest'
import { renameWithRetry } from './atomic-rename.js'

/** A rename that fails with the given codes first, then succeeds. */
function flaky(codes: string[]): {
  calls: number
  rename: (from: string, to: string) => Promise<void>
} {
  let calls = 0
  return {
    get calls() {
      return calls
    },
    rename: async () => {
      const code = codes[calls]
      calls += 1
      if (code) throw Object.assign(new Error(`${code}: locked`), { code })
    },
  }
}

describe('renameWithRetry', () => {
  it('retries a Windows sharing violation and then succeeds', async () => {
    const fs = flaky(['EPERM', 'EBUSY'])
    await renameWithRetry('a.tmp', 'a', {
      rename: fs.rename,
      platform: 'win32',
      delaysMs: [0, 0, 0],
    })
    expect(fs.calls).toBe(3)
  })

  it('gives up once the delays are spent', async () => {
    const fs = flaky(['EPERM', 'EPERM'])
    await expect(
      renameWithRetry('a.tmp', 'a', { rename: fs.rename, platform: 'win32', delaysMs: [0] }),
    ).rejects.toThrow(/EPERM/)
    expect(fs.calls).toBe(2)
  })

  it('does not retry a code that a delay cannot fix', async () => {
    const fs = flaky(['ENOENT'])
    await expect(
      renameWithRetry('a.tmp', 'a', { rename: fs.rename, platform: 'win32', delaysMs: [0, 0] }),
    ).rejects.toThrow(/ENOENT/)
    expect(fs.calls).toBe(1)
  })

  it('keeps the single-attempt POSIX behaviour', async () => {
    const fs = flaky(['EBUSY'])
    await expect(
      renameWithRetry('a.tmp', 'a', { rename: fs.rename, platform: 'linux', delaysMs: [0, 0] }),
    ).rejects.toThrow(/EBUSY/)
    expect(fs.calls).toBe(1)
  })
})
