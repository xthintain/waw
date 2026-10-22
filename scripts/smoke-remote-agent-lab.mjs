/**
 * Full remote-agent shell capability smoke against Host waw-remote-lab.
 * Uses the same bridge/exec path as desktop Remote Agent plugin.
 *
 * Prereq: `bash scripts/smoke-remote-agent-lab.sh` (starts container + SSH host).
 */
import { dirname, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const bridgeUrl = pathToFileURL(
  resolve(root, 'desktop/agent-desktop/src/plugins/remote-bridge.mjs'),
).href
const execUrl = pathToFileURL(
  resolve(root, 'desktop/agent-desktop/src/plugins/remote-exec.mjs'),
).href

const {
  disconnectAllRemoteAgents,
  ensureRemoteAgent,
  listRemoteDirectory,
  remoteHomeDir,
} = await import(bridgeUrl)
const { installRemoteExec } = await import(execUrl)

const HOST = process.env.WAW_REMOTE_LAB_HOST?.trim() || 'waw-remote-lab'
const ROOT = process.env.WAW_REMOTE_LAB_ROOT?.trim() || '/workspace'
const results = []

function ok(name, pass, detail = '') {
  results.push({ name, pass: Boolean(pass), detail: String(detail).slice(0, 240) })
  console.log(`${pass ? 'PASS' : 'FAIL'}  ${name}${detail ? ` — ${String(detail).slice(0, 160)}` : ''}`)
}

function textOf(result) {
  return result?.content?.[0]?.text ?? ''
}

async function main() {
  const home = await remoteHomeDir(HOST)
  ok('remoteHomeDir', home === '/home/agent', home)
  const entries = await listRemoteDirectory(HOST, ROOT)
  ok(
    'listRemoteDirectory',
    entries.some((e) => e.name === 'LAB_READY'),
    entries.map((e) => e.name).join(','),
  )

  globalThis.__wawActiveWorkspace = { kind: 'remote', sshHost: HOST, root: ROOT }
  let stage
  const dispose = installRemoteExec({
    modules: {
      insertStage(_p, spec) {
        stage = spec.stage
        return { ok: true }
      },
      removeStage() {
        return { ok: true }
      },
    },
  })

  const signal = () => new AbortController().signal
  const localMustNotRun = async () => {
    throw new Error('local tool handler ran — remote stage missed')
  }
  const shell = async (command, args = {}) =>
    stage(
      {
        name: 'shell::exec',
        args: { command, description: 'lab', ...args },
        ctx: { signal: signal() },
      },
      localMustNotRun,
    )

  const r1 = await shell('pwd; printf %s "$USER"; hostname')
  const t1 = textOf(r1)
  ok(
    'shell pwd/user via RPC',
    !r1.isError && t1.includes('/workspace') && t1.includes('agent'),
    t1,
  )

  const r2 = await shell('ls -la ./')
  ok('shell ls workspace', !r2.isError && textOf(r2).includes('LAB_READY'), textOf(r2))

  const r3 = await shell('printf hi > probe.txt && cat probe.txt')
  ok('shell write+read file', !r3.isError && textOf(r3).includes('hi'), textOf(r3))

  const write = await stage(
    {
      name: 'fs::write_file',
      args: { path: 'from-rpc.txt', content: 'rpc-ok\n', description: 'lab' },
      ctx: { signal: signal() },
    },
    localMustNotRun,
  )
  ok('fs::write_file', !write.isError && textOf(write).includes('wrote'), textOf(write))

  const read = await stage(
    {
      name: 'fs::read_file',
      args: { path: 'from-rpc.txt', description: 'lab' },
      ctx: { signal: signal() },
    },
    localMustNotRun,
  )
  ok('fs::read_file', !read.isError && textOf(read) === 'rpc-ok\n', JSON.stringify(textOf(read)))

  const st = await stage(
    {
      name: 'fs::stat_path',
      args: { path: 'from-rpc.txt', description: 'lab' },
      ctx: { signal: signal() },
    },
    localMustNotRun,
  )
  ok('fs::stat_path', !st.isError && textOf(st).includes('"isFile": true'), textOf(st))

  const mkdir = await stage(
    {
      name: 'fs::mkdir',
      args: { path: 'rpc-dir/nested', description: 'lab' },
      ctx: { signal: signal() },
    },
    localMustNotRun,
  )
  ok('fs::mkdir', !mkdir.isError && textOf(mkdir).includes('mkdir'), textOf(mkdir))

  const list = await stage(
    {
      name: 'fs::list_dir',
      args: { path: '.', description: 'lab' },
      ctx: { signal: signal() },
    },
    localMustNotRun,
  )
  ok(
    'fs::list_dir',
    !list.isError && textOf(list).includes('from-rpc.txt') && textOf(list).includes('rpc-dir'),
    textOf(list),
  )

  const moved = await stage(
    {
      name: 'fs::move',
      args: { from: 'from-rpc.txt', to: 'rpc-dir/moved.txt', description: 'lab' },
      ctx: { signal: signal() },
    },
    localMustNotRun,
  )
  ok('fs::move', !moved.isError && textOf(moved).includes('moved'), textOf(moved))

  const removed = await stage(
    {
      name: 'fs::remove',
      args: { path: 'rpc-dir', recursive: true, description: 'lab' },
      ctx: { signal: signal() },
    },
    localMustNotRun,
  )
  ok('fs::remove', !removed.isError && textOf(removed).includes('removed'), textOf(removed))

  const fence = await stage(
    {
      name: 'fs::read_file',
      args: { path: '/etc/passwd', description: 'lab' },
      ctx: { signal: signal() },
    },
    localMustNotRun,
  )
  ok('workspace fence', fence.isError && textOf(fence).toLowerCase().includes('outside'), textOf(fence))

  // Transport retry: kill live agent, next ensure should respawn silently.
  const live = await ensureRemoteAgent({ sshHost: HOST, root: ROOT })
  live.child.kill('SIGKILL')
  await new Promise((r) => setTimeout(r, 200))
  const again = await ensureRemoteAgent({ sshHost: HOST, root: ROOT })
  const ping = await again.rpc.call('ping', {})
  ok(
    'silent reconnect after kill',
    ping.ok === true && Number(ping.result?.protocolVersion ?? 0) >= 3,
    JSON.stringify(ping.result),
  )
  await again.rpc.call('write_file', { path: `${ROOT}/from-rpc.txt`, content: 'rpc-ok\n', mkdir: true })
  const exec2 = await again.rpc.call('exec', {
    command: 'test -f from-rpc.txt && cat from-rpc.txt',
    cwd: ROOT,
    timeoutMs: 10_000,
  })
  ok(
    'shell after reconnect',
    exec2.ok && String(exec2.result?.stdout ?? '').includes('rpc-ok'),
    JSON.stringify(exec2.result),
  )

  dispose()
  await disconnectAllRemoteAgents()

  const failed = results.filter((r) => !r.pass)
  console.log('\n---')
  console.log(`total=${results.length} pass=${results.length - failed.length} fail=${failed.length}`)
  if (failed.length) process.exit(1)
  console.log('ALL_PASS')
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})
