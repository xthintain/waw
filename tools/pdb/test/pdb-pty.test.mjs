import { test } from 'node:test'
import assert from 'node:assert'
import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import path from 'node:path'

const DIR = path.dirname(fileURLToPath(import.meta.url))

function startServer() {
  const child = spawn(process.execPath, ['pdb-pty.mjs'], {
    cwd: path.join(DIR, '..'),
    stdio: ['pipe', 'pipe', 'inherit'],
  })
  const msgs = []
  child.stdout.setEncoding('utf8')
  let buf = ''
  child.stdout.on('data', (c) => {
    buf += c
    let i
    while ((i = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, i)
      buf = buf.slice(i + 1)
      if (line.trim()) msgs.push(JSON.parse(line))
    }
  })
  const send = (o) => child.stdin.write(JSON.stringify(o) + '\n')
  const waitFor = (pred, ms = 3000) =>
    new Promise((res, rej) => {
      const t0 = Date.now()
      const iv = setInterval(() => {
        const m = msgs.find(pred)
        if (m) {
          clearInterval(iv)
          res(m)
        } else if (Date.now() - t0 > ms) {
          clearInterval(iv)
          rej(new Error('timeout waiting for ' + pred))
        }
      }, 20)
    })
  return { child, send, waitFor }
}

test('spawn pwsh prints to output then exits 0', async () => {
  const s = startServer()
  s.send({ type: 'spawn', program: 'pwsh.exe', args: ['-NoProfile', '-Command', "'hello pdb'"] })
  const out = await s.waitFor((m) => m.type === 'output' && m.data.includes('hello pdb'))
  assert.ok(out.data.includes('hello pdb'))
  const exit = await s.waitFor((m) => m.type === 'exit')
  assert.equal(exit.code, 0)
  s.child.kill()
})

test('input writes to the pty (echo via Read-Host)', async () => {
  const s = startServer()
  s.send({
    type: 'spawn',
    program: 'pwsh.exe',
    args: ['-NoProfile', '-Command', '$x=Read-Host; "got:$x"'],
  })
  await s.waitFor((m) => m.type === 'spawned' || m.type === 'output')
  s.send({ type: 'input', data: 'abc\n' })
  const out = await s.waitFor((m) => m.type === 'output' && m.data.includes('got:abc'))
  assert.ok(out.data.includes('got:abc'))
  s.child.kill()
})

test('re-spawn keeps new pty alive despite late exit of old pty', async () => {
  const s = startServer()
  // A：短命进程，会被 B 的 spawn kill 而触发迟到的 onExit；B：echo 程序。
  s.send({ type: 'spawn', program: 'pwsh.exe', args: ['-NoProfile', '-Command', "Start-Sleep -Milliseconds 300; 'done'"] })
  s.send({ type: 'spawn', program: 'pwsh.exe', args: ['-NoProfile', '-Command', '$x=Read-Host; "got:$x"'] })
  await s.waitFor((m) => m.type === 'spawned')
  // 先等旧 pty（A）的迟到 exit 事件，确保其 onExit 已执行：bug 存在时此刻 pty 已
  // 被置 null（B 被丢弃），随后对 B 的 input 变成 no-op，got:abc 将永远不出现。
  await s.waitFor((m) => m.type === 'exit')
  s.send({ type: 'input', data: 'abc\n' })
  const out = await s.waitFor((m) => m.type === 'output' && m.data.includes('got:abc'))
  assert.ok(out.data.includes('got:abc'))
  s.child.kill()
})
