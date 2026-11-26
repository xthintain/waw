/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert'
import { EventEmitter } from 'events'
import { PassThrough } from 'stream'
import { spawn, type ChildProcessWithoutNullStreams } from 'child_process'
import * as sinon from 'sinon'
import { Event } from '../../../../base/common/event.js'
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js'
import { killChildTree, WebAgentProcess, windowsTaskkillArgs } from '../../node/webAgentProcess.js'

/**
 * 内存 fake child：stdin/stdout/stderr 用 PassThrough 对，模拟 stdin-server
 * 的 JSON-RPC 行为——stdin 每收到一帧就回写一帧响应（autoRespond=true 时）；
 * stdin.end() 后异步发 exit（模拟 stdin-server `rl.on('close') → process.exit(0)`）。
 */
class FakeChild extends EventEmitter {
  readonly stdin = new PassThrough()
  readonly stdout = new PassThrough()
  readonly stderr = new PassThrough()
  /** 部分用例需要一个存在（但未必真实）的 pid 来走 win32 的 taskkill 分支。 */
  pid: number | undefined
  signalReceived: NodeJS.Signals | undefined
  exitEmitted = false

  constructor(autoRespond: boolean, exitOnStdinEnd = true) {
    super()
    // 恒挂 data 监听：让 stdin 处于 flowing 态，.end() 之后 'end' 事件才会触发
    // （PassThrough 没人消费时不会到 EOF）。
    let rest = ''
    this.stdin.on('data', (chunk: Buffer) => {
      if (!autoRespond) {
        return
      }
      rest += chunk.toString()
      const lines = rest.split(/\r?\n/)
      rest = lines.pop() ?? ''
      for (const line of lines) {
        if (!line.trim()) {
          continue
        }
        const frame = JSON.parse(line) as { id?: number }
        this.stdout.write(`${JSON.stringify({ id: frame.id, result: null })}\n`)
      }
    })
    if (exitOnStdinEnd) {
      this.stdin.on('end', () => {
        // 模拟 stdin-server 读侧 close 后的优雅退出（异步，让调用方先观察到 end）。
        setImmediate(() => this.emitExit(0, null))
      })
    }
  }

  emitError(error: Error): void {
    this.emit('error', error)
  }

  emitExit(code: number | null, signal: NodeJS.Signals | null | undefined): void {
    if (this.exitEmitted) {
      return
    }
    this.exitEmitted = true
    this.emit('exit', code, signal)
  }

  kill(signal?: NodeJS.Signals): boolean {
    this.signalReceived = signal
    // 真实子进程被 kill 会以 signal 退出；同步模拟（emitExit 防重放，stdin end 的
    // 优雅退出 setImmediate 会随后落空）。
    this.emitExit(null, signal)
    return true
  }
}

function toChildProcess(fake: FakeChild): ChildProcessWithoutNullStreams {
  return fake as unknown as ChildProcessWithoutNullStreams
}

function createProcess(
  options: {
    idleTimeoutMs?: number
    autoRespond?: boolean
    exitOnStdinEnd?: boolean
    pid?: number
    platformIsWindows?: boolean
    killTreeFn?: typeof killChildTree
  } = {},
): { process: WebAgentProcess; children: FakeChild[] } {
  const children: FakeChild[] = []
  const spawnFn = ((_command: string, _args: readonly string[], _options: object) => {
    const child = new FakeChild(options.autoRespond ?? true, options.exitOnStdinEnd ?? true)
    child.pid = options.pid
    children.push(child)
    return toChildProcess(child)
  }) as unknown as typeof spawn
  const process = new WebAgentProcess({
    command: 'node',
    args: ['stdin-server.js'],
    spawnFn,
    idleTimeoutMs: options.idleTimeoutMs ?? 60_000,
    platformIsWindows: options.platformIsWindows,
    killTreeFn: options.killTreeFn,
  })
  return { process, children }
}

suite('WebAgentProcess', () => {
  const disposables = ensureNoDisposablesAreLeakedInTestSuite()

  function sleep(ms: number): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, ms))
  }

  /** 轮询到条件成立（setImmediate 让子的异步 exit 有机会先跑），超时后交给断言报错。 */
  async function waitUntil(predicate: () => boolean, timeoutMs = 1_000): Promise<void> {
    const deadline = Date.now() + timeoutMs
    while (!predicate() && Date.now() < deadline) {
      await new Promise((resolve) => setImmediate(resolve))
    }
  }

  test('does not spawn until the first request', async () => {
    const { process, children } = createProcess()
    disposables.add(process)

    assert.deepStrictEqual(children.length, 0)
    await process.listTools()
    assert.deepStrictEqual(children.length, 1)
  })

  test('stops the child gracefully after the idle timeout and respawns on next use', async () => {
    const { process, children } = createProcess({ idleTimeoutMs: 60 })
    disposables.add(process)

    await process.listTools()
    assert.deepStrictEqual(children.length, 1)
    const firstChild = children[0]

    const exited = Event.toPromise(process.onDidExit)
    await sleep(150)

    assert.deepStrictEqual(
      {
        firstChildExited: firstChild.exitEmitted,
        exitedWithCode: await Promise.race([
          exited.then((e) => e.code),
          sleep(100).then(() => null),
        ]),
        spawnCount: children.length,
      },
      {
        firstChildExited: true,
        exitedWithCode: 0,
        spawnCount: 1,
      },
    )

    // 下次使用重新拉起全新子进程。
    await process.listTools()
    assert.deepStrictEqual(children.length, 2)
    assert.deepStrictEqual(children[1].exitEmitted, false)
  })

  test('rejects pending requests when the child fails before exit', async () => {
    // Windows spawn ENOENT emits 'error' (and 'close') but never 'exit'; the
    // dead child must not stay cached or every later request hangs.
    const { process, children } = createProcess({ idleTimeoutMs: 0, autoRespond: false })
    disposables.add(process)

    // 用 run() 而非 listTools()：listTools 在子进程失败时按设计降级为 []，
    // 只有 run() 会把 pending 的 rejection 暴露给调用方。
    const request = process.run({ input: 'hello' })
    await Promise.resolve()
    const failure = request.then(
      () => 'resolved',
      (err: Error) => err.message,
    )
    children[0].emitError(new Error('spawn ENOENT'))
    assert.deepStrictEqual(await failure, 'spawn ENOENT')
  })

  test('does not stop while a run is in flight', async () => {
    const { process, children } = createProcess({ idleTimeoutMs: 60, autoRespond: false })
    disposables.add(process)

    const runPromise = process.run({ input: 'hello' })
    await Promise.resolve()
    assert.deepStrictEqual(children.length, 1)
    const child = children[0]

    await sleep(150)
    assert.deepStrictEqual(
      {
        childExited: child.exitEmitted,
        runSettled: await Promise.race([
          runPromise.then(() => true).catch(() => true),
          sleep(0).then(() => false),
        ]),
      },
      {
        childExited: false,
        runSettled: false,
      },
    )

    // 完成 run 后重新武装空闲计时器。
    child.stdout.write(`${JSON.stringify({ id: 1, result: { events: 0 } })}\n`)
    await runPromise
    await sleep(150)
    assert.deepStrictEqual(child.exitEmitted, true)
  })

  test('idleTimeoutMs 0 disables the idle shutdown', async () => {
    const { process, children } = createProcess({ idleTimeoutMs: 0 })
    disposables.add(process)

    await process.listTools()
    await sleep(100)
    assert.deepStrictEqual(
      {
        childExited: children[0].exitEmitted,
        spawnCount: children.length,
      },
      {
        childExited: false,
        spawnCount: 1,
      },
    )
  })

  test('dispose closes stdin first and lets the child exit gracefully', async () => {
    // idleTimeoutMs 0：隔离 dispose 行为，避免空闲回收先于 dispose 触发。
    const { process, children } = createProcess({ idleTimeoutMs: 0, autoRespond: false })
    disposables.add(process)

    void process.listTools().catch(() => {})
    await Promise.resolve()
    assert.deepStrictEqual(children.length, 1)
    const child = children[0]

    process.dispose()

    // stdin.end() 是优雅信号：先不 kill，等 stdin-server 自己退出（FakeChild 异步 exit）。
    assert.deepStrictEqual(
      {
        killed: child.signalReceived,
        exited: child.exitEmitted,
      },
      {
        killed: undefined,
        exited: false,
      },
    )
    await waitUntil(() => child.exitEmitted)
    assert.deepStrictEqual(
      {
        killed: child.signalReceived,
        exited: child.exitEmitted,
      },
      {
        killed: undefined,
        exited: true,
      },
    )
  })

  test('dispose force-kills the child when it ignores stdin EOF', async () => {
    const clock = sinon.useFakeTimers()
    try {
      const { process, children } = createProcess({
        idleTimeoutMs: 0,
        autoRespond: false,
        exitOnStdinEnd: false,
      })
      disposables.add(process)

      void process.listTools().catch(() => {})
      await Promise.resolve()
      const child = children[0]

      process.dispose()
      assert.strictEqual(child.signalReceived, undefined, 'dispose 先给优雅退出留时间')
      clock.tick(1_000)
      assert.deepStrictEqual(
        {
          signal: child.signalReceived,
          exited: child.exitEmitted,
        },
        {
          signal: 'SIGKILL',
          exited: true,
        },
      )
    } finally {
      clock.restore()
    }
  })

  test('idle fallback tree-kills a child that ignores stdin EOF', async () => {
    const clock = sinon.useFakeTimers()
    try {
      const { process, children } = createProcess({
        idleTimeoutMs: 50,
        autoRespond: false,
        exitOnStdinEnd: false,
      })
      disposables.add(process)

      void process.listTools().catch(() => {})
      await Promise.resolve()
      const child = children[0]

      clock.tick(50) // 空闲到点：关 stdin
      assert.strictEqual(child.signalReceived, undefined)
      clock.tick(2_000) // 兜底强杀
      assert.strictEqual(child.signalReceived, 'SIGKILL')
    } finally {
      clock.restore()
    }
  })

  test('dispose tree-kills immediately when a run is active on Windows', async () => {
    const kills: { pid: number | undefined; signal: NodeJS.Signals }[] = []
    const { process, children } = createProcess({
      idleTimeoutMs: 0,
      autoRespond: false,
      pid: 4242,
      platformIsWindows: true,
      killTreeFn: (child, signal) => {
        kills.push({ pid: child.pid, signal })
      },
    })
    disposables.add(process)

    const runPromise = process.run({ input: 'hello' })
    await Promise.resolve()
    const child = children[0]

    process.dispose()

    // 有活跃 run 时必须在根进程还活着时整树强杀（taskkill /T 才能枚举 pwsh/MCP 子树）。
    assert.deepStrictEqual(kills, [{ pid: 4242, signal: 'SIGKILL' }])
    // 不能先关 stdin：stdin-server 收到 EOF 会立刻 process.exit(0)，子树再也枚举不到。
    assert.strictEqual(child.stdin.writableEnded, false)

    // 收尾 run，避免留下未结算的 promise。
    child.stdout.write(`${JSON.stringify({ id: 1, result: { events: 0 } })}\n`)
    await runPromise
  })

  test('dispose still closes stdin first when a run is active outside Windows', async () => {
    const kills: NodeJS.Signals[] = []
    const { process, children } = createProcess({
      idleTimeoutMs: 0,
      autoRespond: false,
      pid: 4242,
      platformIsWindows: false,
      killTreeFn: (_child, signal) => {
        kills.push(signal)
      },
    })
    disposables.add(process)

    const runPromise = process.run({ input: 'hello' })
    await Promise.resolve()
    const child = children[0]

    process.dispose()

    assert.deepStrictEqual(kills, [])
    assert.strictEqual(child.stdin.writableEnded, true)

    child.stdout.write(`${JSON.stringify({ id: 1, result: { events: 0 } })}\n`)
    await runPromise.catch(() => {})
  })

  test('killChildTree uses taskkill /T /F on Windows', () => {
    assert.deepStrictEqual(windowsTaskkillArgs(4321), ['/PID', '4321', '/T', '/F'])

    const child = new FakeChild(false)
    child.pid = 4321
    const calls: { file: string; args: readonly string[]; windowsHide: boolean }[] = []
    killChildTree(child, 'SIGKILL', {
      platformIsWindows: true,
      execFile: (file, args, options, callback) => {
        calls.push({ file, args, windowsHide: options.windowsHide })
        callback(null)
      },
    })
    assert.deepStrictEqual(calls, [
      { file: 'taskkill.exe', args: ['/PID', '4321', '/T', '/F'], windowsHide: true },
    ])
    // taskkill 成功时不额外发信号（子树已由 taskkill 结束）。
    assert.strictEqual(child.signalReceived, undefined)
  })

  test('killChildTree falls back to child.kill when taskkill cannot run', () => {
    const child = new FakeChild(false)
    child.pid = 4321
    killChildTree(child, 'SIGKILL', {
      platformIsWindows: true,
      execFile: (_file, _args, _options, callback) => callback(new Error('taskkill failed')),
    })
    assert.strictEqual(child.signalReceived, 'SIGKILL')
  })

  test('killChildTree uses child.kill directly outside Windows', () => {
    const child = new FakeChild(false)
    child.pid = 4321
    let taskkillRan = false
    killChildTree(child, 'SIGKILL', {
      platformIsWindows: false,
      execFile: () => {
        taskkillRan = true
      },
    })
    assert.strictEqual(taskkillRan, false)
    assert.strictEqual(child.signalReceived, 'SIGKILL')
  })
})
