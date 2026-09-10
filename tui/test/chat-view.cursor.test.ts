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

/** 设定终端检测环境：conpty=true 置 WT_SESSION（增量路径），否则清空（legacy clear path）。
 * 测试进程可能继承 Windows Terminal 的 WT_SESSION，必须显式控制以确保断言与路径匹配。 */
function setTerminalEnv(conpty: boolean): void {
  if (conpty) {
    process.env.WT_SESSION = '1'
  } else {
    delete process.env.WT_SESSION
    delete process.env.VSCODE_INJECTION
    delete process.env.ConEmuPID
    delete process.env.TERM_PROGRAM
  }
}

/** 假 TTY + 显式 24×80 + 30fps（命中 Ink 节流 trailing 帧竞争的真实参数） */
function keyRender30(conpty = false) {
  setTerminalEnv(conpty)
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
  setTerminalEnv(false)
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

  it('ConPTY（WT_SESSION）：每帧不再全清 \x1b[2J，且光标可见（?25h）', async () => {
    resetChatStoreForTest()
    useChatStore.setState({ llmMeta: { model: 'm', stub: false } })
    const { stdin, stdout, readRaw } = keyRender30(true)
    await sleep(150)
    for (const ch of 'abcde') {
      stdin.write(ch)
      await sleep(10)
    }
    await sleep(300)
    const raw = readRaw()
    // 闪烁根治：ConPTY 系走增量擦除路径 → 输出不含全清序列 \x1b[2J
    expect(raw).not.toContain('\x1b[2J')
    // 光标仍可见（Ink 原生 useCursor 通过 log 写出 ?25h）
    expect(raw).toContain('\x1b[?25h')
    void stdin
    void stdout
  })
})
