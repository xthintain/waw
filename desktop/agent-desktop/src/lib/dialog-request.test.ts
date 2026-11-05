import { beforeEach, describe, expect, it, vi } from 'vitest'

type Mod = typeof import('./dialog-request')

let mod: Mod

beforeEach(async () => {
  vi.resetModules()
  mod = await import('./dialog-request')
})

describe('dialog requests', () => {
  it('resolves a confirm only on an explicit yes', async () => {
    const answer = mod.confirmRequest({ title: '删除项目', danger: true })
    expect(mod.getDialogRequest()).toMatchObject({ kind: 'confirm', title: '删除项目' })

    mod.resolveDialog(true)

    await expect(answer).resolves.toBe(true)
    expect(mod.getDialogRequest()).toBeNull()
  })

  it('treats anything but yes as a cancel', async () => {
    const answer = mod.confirmRequest({ title: '删除对话' })
    mod.resolveDialog(null)
    await expect(answer).resolves.toBe(false)
  })

  it('returns prompt text, or null when cancelled', async () => {
    const named = mod.promptRequest({ title: '重命名', value: 'old' })
    expect(mod.getDialogRequest()).toMatchObject({ kind: 'prompt', value: 'old' })
    mod.resolveDialog('new')
    await expect(named).resolves.toBe('new')

    const cancelled = mod.promptRequest({ title: '重命名' })
    mod.resolveDialog(false)
    await expect(cancelled).resolves.toBeNull()
  })

  it('holds the next request until the visible one is answered', async () => {
    const first = mod.confirmRequest({ title: '第一个' })
    const second = mod.confirmRequest({ title: '第二个' })
    expect(mod.getDialogRequest()?.title).toBe('第一个')

    mod.resolveDialog(false)
    await expect(first).resolves.toBe(false)
    expect(mod.getDialogRequest()?.title).toBe('第二个')

    mod.resolveDialog(true)
    await expect(second).resolves.toBe(true)
    expect(mod.getDialogRequest()).toBeNull()
  })
})
