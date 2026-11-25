#!/usr/bin/env node
/**
 * End-to-end check of the Windows remote path.
 *
 * Exercises the same code the desktop host runs: OS probe → binary upload →
 * PowerShell spawn → ping/exec/file RPC/background jobs. It writes only under
 * `<workspace>/.waw/smoke-<pid>/` and removes that directory at the end.
 *
 * Usage:
 *   node scripts/smoke-remote-windows.mjs <sshHost> [workspaceRoot]
 *
 * The host is never assumed: pass the SSH config alias (or WAW_REMOTE_HOST).
 * The workspace defaults to that host's USERPROFILE and must already exist;
 * the remote agent refuses to run without an absolute root.
 */
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import {
  disconnectAllRemoteAgents,
  listRemoteDirectory,
  remoteDrives,
  remoteHomeDir,
  withRemoteAgent,
} from '../src/plugins/remote-bridge.mjs'
import { isWindowsRoot, normalizeRemoteRoot } from '../src/plugins/remote-os.mjs'

const host = String(process.argv[2] ?? process.env.WAW_REMOTE_HOST ?? '').trim()
if (!host || host.startsWith('-')) {
  process.stderr.write(
    'usage: node scripts/smoke-remote-windows.mjs <sshHost> [workspaceRoot]  (or set WAW_REMOTE_HOST)\n',
  )
  process.exit(2)
}
const workspaceArg = String(process.argv[3] ?? '').trim()

function step(name, detail = '') {
  process.stdout.write(`✓ ${name}${detail ? ` — ${detail}` : ''}\n`)
}

function fail(name, err) {
  process.stderr.write(`✗ ${name}: ${err instanceof Error ? err.message : String(err)}\n`)
  process.exitCode = 1
}

async function call(conn, method, params = {}, timeoutMs = 30_000) {
  const resp = await conn.rpc.call(method, params, { timeoutMs })
  if (!resp.ok) throw new Error(`${method}: ${resp.error ?? 'failed'}`)
  return resp.result ?? {}
}

async function callExpectingFailure(conn, method, params = {}, timeoutMs = 30_000) {
  const resp = await conn.rpc.call(method, params, { timeoutMs })
  if (resp.ok) throw new Error(`${method} was expected to fail but succeeded`)
  return resp.error ?? 'failed'
}

async function main() {
  const home = await remoteHomeDir(host)
  assert.ok(isWindowsRoot(home), `remote home is not a Windows path: ${home}`)
  step('home', home)

  const workspace = normalizeRemoteRoot(workspaceArg || home)
  assert.ok(isWindowsRoot(workspace), `workspace is not a Windows path: ${workspace}`)

  const drives = await remoteDrives(host)
  assert.ok(drives.length > 0, 'the host reported no mounted drives')
  const homeDrive = drives.find((drive) => drive.path === `${home.slice(0, 2).toUpperCase()}/`)
  assert.ok(homeDrive, `HOME drive ${home.slice(0, 2)} is not among ${drives.map((d) => d.name)}`)
  const entries = await listRemoteDirectory(host, '')
  assert.ok(Array.isArray(entries) && entries.length > 0, 'default browse root listing is empty')
  step('browse', `${drives.map((drive) => drive.name).join('/')} · ${homeDrive.path} → ${entries.length} entries`)

  await withRemoteAgent({ sshHost: host, root: workspace }, async (conn) => {
    const ping = await call(conn, 'ping')
    assert.equal(ping.os, 'windows', `ping.os = ${ping.os}`)
    assert.ok(Number(ping.protocolVersion) >= 6, `protocol ${ping.protocolVersion}`)
    assert.match(String(ping.shell), /^(pwsh|powershell)$/)
    assert.ok(Array.isArray(ping.shells) && ping.shells.includes('gitbash'), `shells: ${ping.shells}`)
    assert.equal(ping.capabilities?.posixScripts, true)
    assert.equal(ping.posixShell, 'gitbash')
    step('ping', `${ping.shell} + ${ping.shells.join('/')} · protocol ${ping.protocolVersion}`)

    const located = await call(conn, 'exec', {
      command: 'Get-Location | Select-Object -ExpandProperty Path',
      cwd: workspace,
    })
    assert.equal(located.exitCode, 0, located.stderr)
    assert.ok(
      String(located.stdout).toLowerCase().includes(workspace.toLowerCase().replace(/\//g, '\\')),
      `Get-Location returned ${located.stdout}`,
    )
    step('exec cwd', String(located.stdout).trim())

    // Both shells run the SAME `exec`; the caller names which language it wrote.
    const bashSystem = await call(conn, 'exec', {
      command: 'uname -s && pwd',
      cwd: workspace,
      shell: 'gitbash',
    })
    assert.equal(bashSystem.exitCode, 0, bashSystem.stderr)
    assert.match(String(bashSystem.stdout), /^(MINGW|MSYS)/)
    // MSYS reports the drive as `/c/...`; derive it from the workspace rather
    // than assuming any particular drive or user.
    const msysPath = `/${workspace[0].toLowerCase()}${workspace.slice(2)}`
    assert.ok(
      String(bashSystem.stdout).toLowerCase().includes(msysPath.toLowerCase()),
      `gitbash pwd does not contain ${msysPath}: ${bashSystem.stdout}`,
    )
    step('exec gitbash', String(bashSystem.stdout).trim().split('\n').join(' · '))

    const bashLoop = await call(conn, 'exec', {
      command: 'for i in 1 2; do echo "n=$i"; done',
      cwd: workspace,
      shell: 'posix',
    })
    assert.equal(bashLoop.exitCode, 0, bashLoop.stderr)
    assert.equal(String(bashLoop.stdout).trim(), 'n=1\nn=2')
    step('exec posix loop')

    const chinese = await call(conn, 'exec', {
      command: "Write-Output '中文-ok'",
      cwd: workspace,
    })
    assert.equal(chinese.exitCode, 0, chinese.stderr)
    assert.ok(String(chinese.stdout).includes('中文-ok'), `stdout: ${chinese.stdout}`)
    step('exec utf8')

    const failed = await call(conn, 'exec', {
      command: `Get-Item -LiteralPath '${workspace.slice(0, 2)}/waw-smoke-missing-${randomUUID().slice(0, 8)}'`,
      cwd: workspace,
    })
    assert.notEqual(failed.exitCode, 0, 'a failing cmdlet reported exit 0')
    assert.ok(
      String(failed.stderr).trim().length > 0,
      'a failing cmdlet produced no error text',
    )
    step('exec failure', `exit ${failed.exitCode}`)

    const dir = `${workspace}/.waw/smoke-${process.pid}`
    await call(conn, 'write_file', { path: `${dir}/hello.txt`, content: '第一行\nsecond\n', mkdir: true })
    const readBack = await call(conn, 'read_file', { path: `${dir}/hello.txt` })
    assert.equal(readBack.content, '第一行\nsecond\n')
    const st = await call(conn, 'stat', { path: `${dir}/hello.txt` })
    assert.equal(st.isDir, false)
    assert.ok(Number(st.size) > 0)
    const listed = await call(conn, 'list_dir', { path: dir })
    assert.ok(
      (listed.entries ?? []).some((entry) => entry.name === 'hello.txt'),
      'hello.txt is not listed',
    )
    step('files', `${dir} (write/read/stat/list)`)

    await call(conn, 'remove', { path: `${dir}/hello.txt` })
    const missing = await callExpectingFailure(conn, 'stat', { path: `${dir}/hello.txt` })
    step('remove', String(missing).slice(0, 60))

    const started = await call(conn, 'job_start', {
      command: "Start-Sleep -Seconds 20; Write-Output 'job-done'",
      cwd: workspace,
    })
    const bashJob = await call(conn, 'job_start', {
      command: 'sleep 20; echo bash-job-done',
      cwd: workspace,
      shell: 'gitbash',
    })
    assert.ok(bashJob.jobId, 'bash job_start returned no id')
    await new Promise((resolve) => setTimeout(resolve, 800))
    const bashRunning = await call(conn, 'job_output', { jobId: bashJob.jobId })
    assert.equal(bashRunning.state, 'running')
    await call(conn, 'job_kill', { jobId: bashJob.jobId })
    step('job gitbash', bashJob.jobId)
    assert.ok(started.jobId, 'job_start returned no id')
    await new Promise((resolve) => setTimeout(resolve, 1200))
    const running = await call(conn, 'job_output', { jobId: started.jobId })
    assert.equal(running.state, 'running', `job state ${running.state}`)
    await call(conn, 'job_kill', { jobId: started.jobId })
    let finalState = 'running'
    for (let i = 0; i < 20 && finalState === 'running'; i += 1) {
      await new Promise((resolve) => setTimeout(resolve, 250))
      finalState = String((await call(conn, 'job_output', { jobId: started.jobId })).state)
    }
    assert.notEqual(finalState, 'running', 'job still running after kill')
    step('job', `${started.jobId} → ${finalState}`)

    await call(conn, 'exec', {
      command: `Remove-Item -LiteralPath '${dir.replace(/\//g, '\\')}' -Recurse -Force -ErrorAction SilentlyContinue`,
      cwd: workspace,
    })
    step('cleanup', dir)
  })

  if (process.exitCode) process.stderr.write('SMOKE FAILED\n')
  else process.stdout.write(`SMOKE OK on ${host} (${workspace})\n`)
}

main()
  .catch((err) => {
    fail('smoke', err)
    process.stderr.write('SMOKE FAILED\n')
  })
  .finally(async () => {
    // The pooled SSH child keeps stdout open; without this the script would
    // report and then hang instead of exiting.
    await disconnectAllRemoteAgents()
    process.exit(process.exitCode ? 1 : 0)
  })
