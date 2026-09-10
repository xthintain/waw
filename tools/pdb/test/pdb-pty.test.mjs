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
