// ChatView 帧高 smoke：renderToString 数行数 == rows 兜底（24），验证满屏帧管线
//（视口切片/尾巴补位/顶栏在首/状态栏在末）。runtime 以 stub controller mock，避免 bootstrap 真实 I/O。
// 键位路由测试（P3 E=deny+explain）：Ink render + 假 TTY stdin 模拟按键，断言 respondHitl 调用与帧文本。
/* eslint-disable no-control-regex -- 断言前剥离 ANSI 色码 */
import { PassThrough } from 'node:stream'
import { createElement } from 'react'
import { render, renderToString } from 'ink'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../src/runtime.js', () => ({
  controller: {
    bootstrap: async () => {},
    send: async () => {},
    interrupt: () => {},
    respondHitl: vi.fn(),
    shutdown: () => {},
  },
}))

import { ChatView } from '../src/ui/chat-view.js'
import { resetChatStoreForTest, useChatStore } from '../src/state/chat-store.js'
import { controller } from '../src/runtime.js'

/** 去 ANSI 码后的行文本 */
function strippedLines(): string[] {
  const out = renderToString(createElement(ChatView))
  return out.replace(/\x1b\[[0-9;?]*[a-zA-Z]/g, '').split('\n')
}

/** 最近一次假 TTY 渲染实例（afterEach 卸载，防 Ink 实例泄漏） */
let mountedApp: ReturnType<typeof render> | null = null

/** 假 TTY 渲染：Ink 从 mock stdin 读按键，输出进 PassThrough（读取即增量消费）。 */
function keyRender() {
  const stdin = new PassThrough()
  const stdout = new PassThrough()
  const stderr = new PassThrough()
  ;(stdin as unknown as Record<string, unknown>).isTTY = true
  ;(stdin as unknown as Record<string, unknown>).setRawMode = () => {}
  ;(stdin as unknown as Record<string, unknown>).ref = () => {}
  ;(stdin as unknown as Record<string, unknown>).unref = () => {}
  ;(stdout as unknown as Record<string, unknown>).isTTY = true
  mountedApp = render(createElement(ChatView), {
    stdin,
    stdout,
    stderr,
    patchConsole: false,
    exitOnCtrlC: false,
    maxFps: 60,
  })
  // 取增量输出中的最后一帧（Ink 全帧重绘：每帧以 2J 起手）
  const readFrame = (): string => {
    const raw = String(stdout.read() ?? '')
    const frames = raw.split('\x1b[2J')
    return frames.length > 0
      ? frames[frames.length - 1]!.replace(/\x1b\[[0-9;?]*[a-zA-Z]/g, '')
      : ''
  }
  return { stdin, readFrame }
}

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))

beforeEach(() => {
  resetChatStoreForTest()
  vi.mocked(controller.respondHitl).mockClear()
})

afterEach(() => {
  mountedApp?.unmount()
  mountedApp = null
})

describe('ChatView 满屏帧（renderToString smoke）', () => {
  it('空闲态恰 24 行：顶栏在前、输入行 + 状态栏在末、问题块置顶展开', () => {
    useChatStore.setState({ llmMeta: { model: 'stub-llm', stub: true } })
    useChatStore.getState().addUserText('hello')
    const lines = strippedLines()
    expect(lines).toHaveLength(24)
    expect(lines[0]).toContain('W · A · W')
    expect(lines[1]).toContain('──')
    expect(lines[22]).toContain('❯')
    expect(lines[23]).toContain('stub-llm (stub demo, no apiKey)')
    // 问题块置顶锚定：双分页线 + 涂色正文自视口顶展开，下方留白
    expect(lines[2]).toContain('──')
    expect(lines[3]).toContain('❯ hello')
    expect(lines[4]).toContain('──')
    expect(lines[5]).toBe('')
  })

  it('历史超出视口：切片后仍恒 24 行（offset 0 = 跟随最新）', () => {
    useChatStore.getState().runStarted('r1')
    for (let i = 0; i < 40; i += 1) {
      useChatStore.getState().pushSystem(`history line ${i}`)
    }
    const lines = strippedLines()
    expect(lines).toHaveLength(24)
    // 视口 20 行显示最新 20 条（最后一条贴输入行上方）
    expect(lines[21]).toContain('history line 39')
    expect(lines[2]).not.toContain('history line 0')
  })

  it('流式态：尾巴吃满剩余行、视口归零，总行数不变', () => {
    useChatStore.setState({ llmMeta: { model: 'm', stub: false } })
    useChatStore.getState().runStarted('r1')
    useChatStore.getState().dispatchEvent({ type: 'token', text: 'streaming now' } as never)
    const lines = strippedLines()
    expect(lines).toHaveLength(24)
    // 尾巴内容贴输入行（其上为空行补位；Ink 行尾 trim → 空行为 ''）
    expect(lines[21]).toContain('streaming now')
    expect(lines[3]).toBe('')
  })

  it('运行中置顶：问题块钉视口顶，回答流在下方展开，帧高不变', () => {
    useChatStore.setState({ llmMeta: { model: 'm', stub: false } })
    useChatStore.getState().addUserText('hello')
    useChatStore.getState().runStarted('r1')
    useChatStore.getState().dispatchEvent({ type: 'token', text: 'answer' } as never)
    const lines = strippedLines()
    expect(lines).toHaveLength(24)
    // 问题块自视口顶（置顶预算 3 行：双分页线 + 正文）
    expect(lines[2]).toContain('──')
    expect(lines[3]).toContain('❯ hello')
    expect(lines[4]).toContain('──')
    // 回答流贴输入行，置顶块与回答之间为尾巴补位空行
    expect(lines[21]).toContain('answer')
    expect(lines[5]).toBe('')
  })

  it('hubOpen：面板替换视口（眉标行 + 条目），流式尾巴让位，帧高不变', () => {
    useChatStore.setState({ llmMeta: { model: 'm', stub: false } })
    useChatStore.getState().openHub()
    useChatStore.getState().hubSetData([
      {
        kind: 'plugin',
        id: 'p1',
        name: 'filesystem',
        pluginKind: 'mcp',
        status: 'connected',
        loaded: true,
        toolCount: 2,
        useCount: 4,
        readonly: false,
      },
      { kind: 'tool', name: 'misc::echo', source: 'builtin', state: 'enabled' },
    ])
    useChatStore.getState().runStarted('r1')
    useChatStore.getState().dispatchEvent({ type: 'token', text: 'streaming now' } as never)
    const lines = strippedLines()
    expect(lines).toHaveLength(24)
    expect(lines[2]).toContain('tools · 1 plugins · 1 tools')
    expect(lines[3]).toContain('filesystem')
    // 流式尾巴让位：面板打开时 streaming 文本不渲染
    expect(lines.some((l) => l.includes('streaming now'))).toBe(false)
    // 输入行/状态栏仍钉底
    expect(lines[22]).toContain('❯')
    expect(lines[23]).toContain('m')
  })

  it('prompt 类 HITL（ask_human）：面板让位（同审批类），HITL 提示与输入行恢复', () => {
    useChatStore.setState({ llmMeta: { model: 'm', stub: false } })
    useChatStore.getState().openHub()
    useChatStore
      .getState()
      .hubSetData([{ kind: 'tool', name: 'misc::echo', source: 'builtin', state: 'enabled' }])
    useChatStore.getState().dispatchEvent({
      type: 'human_in_the_loop',
      prompt: '继续吗？',
      callId: 'c1',
      requestId: 'r1',
      kind: 'prompt',
    } as never)
    const lines = strippedLines()
    expect(lines).toHaveLength(24)
    // 面板不渲染（hub header 缺席），HITL 卡可见，输入行可作答
    expect(lines.some((l) => l.includes('tools ·'))).toBe(false)
    expect(lines.some((l) => l.includes('Agent question'))).toBe(true)
    expect(lines[22]).toContain('❯')
  })

  it('运行中工具行：elapsed + 插件源段（恒 1 行）；无源插件不显示插件段', () => {
    useChatStore.setState({ llmMeta: { model: 'm', stub: false } })
    useChatStore.getState().setTools([
      {
        name: 'fs::read_file',
        inputSchema: { type: 'object', properties: {} },
        pluginId: 'filesystem',
        pluginName: 'fs2',
      },
      { name: 'shell::exec', inputSchema: { type: 'object', properties: {} } },
    ] as never)
    useChatStore.getState().runStarted('r1')
    useChatStore.getState().dispatchEvent({
      type: 'tool_call',
      callId: 'c1',
      tool: 'fs::read_file',
      args: { path: 'package.json' },
    } as never)
    let lines = strippedLines()
    expect(lines).toHaveLength(24)
    let row = lines.find((l) => l.includes('fs::read_file'))
    expect(row).toBeTruthy()
    expect(row).toContain('package.json')
    expect(row).toMatch(/· \d+ms/)
    expect(row).toContain('· fs2')
    // 无源插件：elapsed 段仍显示，插件段不显示
    useChatStore
      .getState()
      .dispatchEvent({ type: 'tool_call', callId: 'c2', tool: 'shell::exec', args: {} } as never)
    lines = strippedLines()
    row = lines.find((l) => l.includes('shell::exec'))
    expect(row).toBeTruthy()
    expect(row).toMatch(/· \d+ms/)
    expect(row).not.toContain('fs2')
  })

  it('完成后折叠：整段交换存根化为两行（问题底色行 + 摘要行），帧高不变', () => {
    useChatStore.setState({ llmMeta: { model: 'm', stub: false } })
    useChatStore.getState().addUserText('hello')
    useChatStore.getState().runStarted('r1')
    useChatStore.getState().dispatchEvent({ type: 'token', text: 'the answer' } as never)
    useChatStore.getState().dispatchEvent({ type: 'done' } as never)
    useChatStore.getState().runFinished()
    const lines = strippedLines()
    expect(lines).toHaveLength(24)
    // 存根顶部对齐（用户设定）：问题行 + 摘要行在视口顶，下方留白
    expect(lines[2]).toContain('❯ hello')
    expect(lines[3]).toContain('Ctrl+E expand')
    expect(lines[4]).toBe('')
    // 回答已折叠，不再出现在视口
    expect(lines.some((l) => l.includes('the answer'))).toBe(false)
  })
})

/** 灌入 shell 黑名单审批（P3 E=deny+explain 用例的公共前置） */
function seedShellApproval(): void {
  useChatStore.setState({ llmMeta: { model: 'm', stub: false } })
  useChatStore.getState().runStarted('r1')
  useChatStore.getState().dispatchEvent({
    type: 'human_in_the_loop',
    prompt: '黑名单命中：禁止 rm -rf *。',
    callId: 'c1',
    requestId: 'r1',
    kind: 'shell_approval',
    shell: { command: 'rm -rf *', matchedRule: 'rm -rf *' },
  } as never)
}

describe('ChatView E=deny+explain 键位路由（假 TTY 按键）', () => {
  it('按 e → 输入行前缀 deny: ；输入 + Enter → respondHitl 收到 deny: <input>，回审批面', async () => {
    seedShellApproval()
    const { stdin, readFrame } = keyRender()
    await sleep(80)

    stdin.write('e')
    await sleep(120)
    const explainFrame = readFrame()
    // 空输入时 Ink 行尾裁剪空格 → 行恰为 "deny:"
    expect(explainFrame.split('\n').map((l) => l.trimEnd())).toContain('deny:')
    // 审批卡仍在、等待提示让位于 deny: 输入行
    expect(explainFrame).not.toContain('(awaiting approval')

    stdin.write('because')
    await sleep(120)
    expect(readFrame()).toContain('deny: because')

    stdin.write('\r')
    await sleep(120)
    const afterFrame = readFrame()
    expect(afterFrame).toContain('(awaiting approval: Y approve / n deny / E deny+explain)')
    expect(afterFrame).not.toContain('deny:')
    expect(vi.mocked(controller.respondHitl).mock.calls).toEqual([['deny: because']])
  })

  it('Esc 取消 explain 子态：回审批面（审批卡保留），不触发 respondHitl', async () => {
    seedShellApproval()
    const { stdin, readFrame } = keyRender()
    await sleep(80)

    stdin.write('e')
    await sleep(120)
    expect(
      readFrame()
        .split('\n')
        .map((l) => l.trimEnd()),
    ).toContain('deny:')

    stdin.write('\x1b')
    await sleep(150)
    const afterFrame = readFrame()
    expect(afterFrame).not.toContain('deny:')
    expect(afterFrame).toContain('(awaiting approval: Y approve / n deny / E deny+explain)')
    expect(vi.mocked(controller.respondHitl).mock.calls).toEqual([])
  })

  it('E 态组合帧高恒 24 行（审批卡 + deny: 输入行 + 状态栏）', async () => {
    seedShellApproval()
    const { stdin, readFrame } = keyRender()
    await sleep(80)

    stdin.write('e')
    await sleep(120)
    const frame = readFrame()
    expect(frame.split('\n')).toHaveLength(24)
    expect(frame.split('\n').map((l) => l.trimEnd())).toContain('deny:')

    stdin.write('reason text')
    await sleep(120)
    expect(readFrame().split('\n')).toHaveLength(24)
  })

  it('e 后直接 Enter（空原因）：respondHitl 收到标准 deny 回退', async () => {
    seedShellApproval()
    const { stdin, readFrame } = keyRender()
    await sleep(80)

    stdin.write('e')
    await sleep(120)
    stdin.write('\r')
    await sleep(120)
    const afterFrame = readFrame()
    expect(afterFrame).toContain('(awaiting approval: Y approve / n deny / E deny+explain)')
    expect(vi.mocked(controller.respondHitl).mock.calls).toEqual([['deny']])
  })

  it('plan_approval 按 e 不进入 explain（仅 shell_approval 支持 E）', async () => {
    useChatStore.setState({ llmMeta: { model: 'm', stub: false } })
    useChatStore.getState().runStarted('r1')
    useChatStore.getState().dispatchEvent({
      type: 'human_in_the_loop',
      prompt: '是否创建计划？',
      callId: 'c2',
      requestId: 'r1',
      kind: 'plan_approval',
    } as never)
    const { stdin, readFrame } = keyRender()
    await sleep(80)

    stdin.write('e')
    await sleep(120)
    expect(readFrame()).not.toContain('deny: ')
    expect(vi.mocked(controller.respondHitl).mock.calls).toEqual([])
  })
})

describe('输入行字符（Ink shift 属性；S5：大写不再被丢弃）', () => {
  it('大写字母/符号正常进入输入行并渲染', async () => {
    useChatStore.setState({ llmMeta: { model: 'm', stub: false } })
    useChatStore.getState().runStarted('r1')
    const { stdin, readFrame } = keyRender()
    await sleep(80)

    stdin.write('ABC @#')
    await sleep(120)
    // 未按 Enter：文本停留在输入行（大写字符不再被 key.shift 拦截丢弃）
    expect(readFrame()).toContain('ABC @#')
  })
})
