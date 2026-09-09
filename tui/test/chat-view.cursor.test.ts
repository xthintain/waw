// P-A 光标回归（review 必改 #1 验收用例）：Ink 原生 useCursor + 突发输入 +
// 断言「最后一帧」结尾含光标序列。win32 满屏恒走 clearTerminal 帧路径——
// `patches/ink@7.1.1.patch` 为 clear path 补上与增量路径一致的变化门控，
// 否则节流 trailing 帧（无新提交）会无条件重写整帧并消费 cursorDirty，
// log.sync 走「隐藏光标」分支写出 ?25l，最终帧无 ?25h（探针实证：无补丁 3/3 红）。
// 本用例同时验证 y 补偿：帧 24 行、输入行 23 → 后缀 `\x1b[1A`（上移 1）。
/* eslint-disable no-control-regex -- 断言原始 ANSI 光标序列 */
import { PassThrough } from 'node:stream'
import { createElement } from 'react'
import { render } from 'ink'
import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('../src/runtime.js', () => ({
  controller: {
    bootstrap: async () => {},
    send: async () => {},
    interrupt: () => {},
    respondHitl: () => {},
    shutdown: () => {},
  },
}))

import { ChatView } from '../src/ui/chat-view.js'
import { resetChatStoreForTest, useChatStore } from '../src/state/chat-store.js'

let mountedApp: ReturnType<typeof render> | null = null

/** 假 TTY + 显式 24×80 + 30fps（命中 Ink 节流 trailing 帧竞争的真实参数） */
function keyRender30() {
  const stdin = new PassThrough()
  const stdout = new PassThrough()
  const stderr = new PassThrough()
  ;(stdin as unknown as Record<string, unknown>).isTTY = true
  ;(stdin as unknown as Record<string, unknown>).setRawMode = () => {}
  ;(stdin as unknown as Record<string, unknown>).ref = () => {}
  ;(stdin as unknown as Record<string, unknown>).unref = () => {}
  ;(stdout as unknown as Record<string, unknown>).isTTY = true
  ;(stdout as unknown as Record<string, unknown>).rows = 24
  ;(stdout as unknown as Record<string, unknown>).columns = 80
  mountedApp = render(createElement(ChatView), {
    stdin,
    stdout,
    stderr,
    patchConsole: false,
    exitOnCtrlC: false,
    maxFps: 30,
  })
  return { stdin, stdout, readRaw: (): string => String(stdout.read() ?? '') }
}

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))

afterEach(() => {
  mountedApp?.unmount()
  mountedApp = null
})

describe.skipIf(process.platform !== 'win32')('ChatView 光标（maxFps 30 突发输入）', () => {
  it('最后一帧结尾含光标序列（上移 + 列定位 + ?25h），无 ?25l', async () => {
    resetChatStoreForTest()
    useChatStore.setState({ llmMeta: { model: 'm', stub: false } })
    const { stdin, stdout, readRaw } = keyRender30()
    await sleep(150)
    for (const ch of 'abcde') {
      stdin.write(ch)
      await sleep(10)
    }
    await sleep(300)
    const raw = readRaw()
    const frames = raw.split('\x1b[2J')
    const last = frames[frames.length - 1] ?? ''
    // Ink 原生后缀：`\x1b[{n}A\x1b[{x}G\x1b[?25h`（n=自帧尾上移，x=插入点列）
    expect(last).toContain('\x1b[?25h')
    expect(last).toMatch(/\x1b\[\d+A\x1b\[\d+G\x1b\[\?25h/)
    expect(last).not.toContain('\x1b[?25l')
    // y 补偿：24 行帧、输入行 1-based 23 → 自帧尾上移 1 行
    expect(last).toContain('\x1b[1A')
    void stdout
  })
})
