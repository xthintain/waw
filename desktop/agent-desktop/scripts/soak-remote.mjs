#!/usr/bin/env node
/**
 * Long-run soak for one remote host.
 *
 * Every cycle mixes the RPC families a model actually uses — ping, listing,
 * both shells, file read/write, and a background job that must be killed — and
 * every sample asks the host for its own memory/handle/process picture. The
 * point is drift, not throughput: a leak shows up as agents whose working set
 * or handle count only grows, as an agent count that never comes back down, or
 * as latency percentiles that keep climbing.
 *
 * Nothing about the host is baked in: the SSH alias, duration, cadence and
 * workspace are arguments, and the default workspace is the remote user's own
 * home. The agent binary is the bridge's choice for the OS/arch it probes.
 *
 * Usage:
 *   node scripts/soak-remote.mjs <sshHost> [--minutes 30] [--interval 5]
 *        [--sample 15] [--workspace /abs/remote/path] [--json out.json]
 *
 * Exits non-zero if any operation failed enough to be reported (the run itself
 * finishes normally; Ctrl-C still cleans up the remote scratch directory).
 */
import { randomBytes } from 'node:crypto'
import { writeFileSync } from 'node:fs'
import {
  disconnectAllRemoteAgents,
  remoteHomeDir,
  remoteShellCapabilities,
  withRemoteAgent,
} from '../src/plugins/remote-bridge.mjs'
import { normalizeRemoteRoot, psQuote, remoteFlavorOf } from '../src/plugins/remote-os.mjs'

const out = (line) => process.stdout.write(`${line}\n`)
const err = (line) => process.stderr.write(`${line}\n`)
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

function usage(problem) {
  if (problem) err(`soak: ${problem}`)
  err(
    'usage: node scripts/soak-remote.mjs <sshHost> [--minutes 30] [--interval 5] [--sample 15] [--workspace /abs/path] [--json out.json]',
  )
  process.exit(2)
}

const argv = process.argv.slice(2)
const host = String(argv.shift() ?? '').trim()
if (!host || host.startsWith('-')) usage('sshHost is required')

const opts = { minutes: 30, interval: 5, sample: 15, workspace: '', json: '' }
for (let i = 0; i < argv.length; i += 1) {
  const flag = argv[i]
  const value = argv[i + 1]
  if (!flag.startsWith('--')) usage(`unexpected argument ${flag}`)
  if (value == null) usage(`${flag} needs a value`)
  i += 1
  switch (flag) {
    case '--minutes':
      opts.minutes = Number(value)
      break
    case '--interval':
      opts.interval = Number(value)
      break
    case '--sample':
      opts.sample = Number(value)
      break
    case '--workspace':
      opts.workspace = value
      break
    case '--json':
      opts.json = value
      break
    default:
      usage(`unknown flag ${flag}`)
  }
}
if (!(opts.minutes > 0) || !(opts.interval > 0) || !(opts.sample > 0)) {
  usage('minutes, interval and sample must be positive numbers')
}

const latencies = new Map()
const failures = []
let stopping = false
let lastSampleAt = 0
const agentCounts = []
let sampleBug = ''

function record(name, startedAt) {
  const list = latencies.get(name) ?? []
  list.push(Date.now() - startedAt)
  latencies.set(name, list)
}

function stats(list) {
  if (!list?.length) return null
  const sorted = [...list].sort((a, b) => a - b)
  const at = (q) => sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))]
  return {
    n: sorted.length,
    min: sorted[0],
    p50: at(0.5),
    p95: at(0.95),
    max: sorted[sorted.length - 1],
  }
}

async function rpc(target, method, params = {}, timeoutMs = 60_000) {
  return withRemoteAgent(target, async (conn) => {
    const resp = await conn.rpc.call(method, params, { timeoutMs })
    if (!resp.ok) throw new Error(`${method}: ${resp.error ?? 'failed'}`)
    return resp.result ?? {}
  })
}

async function measure(target, name, fn) {
  const startedAt = Date.now()
  try {
    return await fn()
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    failures.push({ at: new Date().toISOString(), op: name, message })
    err(`✗ ${name} — ${message}`)
    throw error
  } finally {
    // Count failed attempts too: a timeout is part of the latency picture.
    record(name, startedAt)
  }
}

/**
 * One sampling round, executed ON the remote agent (an extra `exec`), so a
 * wedged agent fails the sample instead of hiding behind a second SSH channel.
 * The answer is JSON on both platforms so the comparison stays mechanical.
 */
async function sample(target, flavor) {
  const windowsScript =
    "$os=Get-CimInstance Win32_OperatingSystem;" +
    "$a=@(Get-CimInstance Win32_Process -Filter \"Name LIKE 'waw-remote-agent%'\" | ForEach-Object {" +
    "$p=Get-Process -Id $_.ProcessId -ErrorAction SilentlyContinue;" +
    "[pscustomobject]@{id=$_.ProcessId;wsMB=[math]::Round($_.WorkingSetSize/1MB,1);" +
    'handles=if($p){$p.HandleCount}else{$null};cpuSec=if($p){[math]::Round($p.CPU,1)}else{$null};' +
    "threads=if($p){$p.Threads.Count}else{$null}}});" +
    "[pscustomobject]@{freeMB=[math]::Round($os.FreePhysicalMemory/1KB,0);" +
    "commitMB=[math]::Round(($os.TotalVirtualMemorySize-$os.FreeVirtualMemory)/1KB,0);" +
    'agents=@($a)}|ConvertTo-Json -Depth 4 -Compress'
  // POSIX answers as plain lines: embedding JSON in a shell one-liner is a
  // quoting minefield, and the fields are few.
  const posixScript =
    "printf 'free_mb '; awk '/MemAvailable/{print int($2/1024)}' /proc/meminfo 2>/dev/null || echo 0; " +
    "for pid in $(pgrep -f '[w]aw-remote-agent' 2>/dev/null); do " +
    "rss=$(awk '/VmRSS/{print int($2/1024)}' /proc/$pid/status 2>/dev/null); " +
    'fds=$(ls /proc/$pid/fd 2>/dev/null | wc -l); ' +
    "th=$(awk '/Threads/{print $2}' /proc/$pid/status 2>/dev/null); " +
    "printf 'agent %s %s %s %s\\n' \"$pid\" \"${rss:-0}\" \"${fds:-0}\" \"${th:-0}\"; done"

  const result = await rpc(
    target,
    'exec',
    {
      command: flavor === 'windows' ? windowsScript : posixScript,
      shell: flavor === 'windows' ? 'powershell' : 'posix',
    },
    30_000,
  )
  const text = String(result.stdout ?? '').trim()
  if (flavor === 'windows') {
    const json = text.split(/\r?\n/).filter(Boolean).pop() ?? '{}'
    const parsed = JSON.parse(json)
    const agents = Array.isArray(parsed.agents) ? parsed.agents : parsed.agents ? [parsed.agents] : []
    agentCounts.push(agents.length)
    return { freeMB: parsed.freeMB, commitMB: parsed.commitMB, agents }
  }
  let freeMB = null
  const agents = []
  for (const line of text.split(/\r?\n/)) {
    const free = /^free_mb\s+(\d+)/.exec(line)
    if (free) freeMB = Number(free[1])
    const agent = /^agent\s+(\d+)\s+(\d+)\s+(\d+)\s+(\d+)/.exec(line)
    if (agent) {
      agents.push({
        id: Number(agent[1]),
        wsMB: Number(agent[2]),
        handles: Number(agent[3]),
        threads: Number(agent[4]),
      })
    }
  }
  agentCounts.push(agents.length)
  return { freeMB, commitMB: null, agents }
}

function progress(sampleNow, elapsedMin) {
  const parts = [...latencies.entries()]
    .map(([name, list]) => {
      const s = stats(list)
      return `${name} p50=${s.p50}ms p95=${s.p95}ms`
    })
    .join(' · ')
  const agentText = sampleNow.agents
    .map((a) => `#${a.id} ${a.wsMB}MB/${a.handles ?? '?'}h`)
    .join(', ')
  out(
    `[${elapsedMin.toFixed(1)}m] ops=${[...latencies.values()].reduce((n, l) => n + l.length, 0)} ` +
      `fail=${failures.length} free=${sampleNow.freeMB}MB agents=[${agentText}] ${parts}`,
  )
}

async function main() {
  const workspace = normalizeRemoteRoot(opts.workspace || (await remoteHomeDir(host)))
  const flavor = remoteFlavorOf(workspace)
  const target = { sshHost: host, root: workspace }
  const caps = await remoteShellCapabilities(target).catch(() => null)
  const hasGitBash = caps?.os === 'windows' && (caps.shells ?? []).includes('gitbash')

  const soakDir = `${workspace.replace(/\/+$/, '')}/.waw/soak-${process.pid}-${Date.now()
    .toString(36)
    .slice(-6)}`
  const mkdir =
    flavor === 'windows'
      ? `[IO.Directory]::CreateDirectory(${psQuote(soakDir.replace(/\//g, '\\'))}) | Out-Null`
      : `mkdir -p ${JSON.stringify(soakDir)}`
  await rpc(
    target,
    'exec',
    { command: mkdir, shell: flavor === 'windows' ? 'powershell' : 'posix' },
    30_000,
  )

  out(
    `soak ${host} → ${workspace} (${flavor}), ${opts.minutes} min, ` +
      `cycle ${opts.interval}s, sample ${opts.sample}s, gitbash=${hasGitBash ? 'yes' : 'no'}`,
  )
  out(`scratch ${soakDir}`)

  const startedAt = Date.now()
  const endsAt = startedAt + opts.minutes * 60_000
  let cycle = 0
  let lastSample = null
  let consecutiveFailures = 0
  const firstSampleAt = startedAt

  while (Date.now() < endsAt && !stopping) {
    cycle += 1
    try {
      await measure(target, 'ping', () => rpc(target, 'ping', {}))
      await measure(target, 'list_dir', () => rpc(target, 'list_dir', { path: workspace }))
      await measure(target, 'exec:pwsh', () =>
        rpc(target, 'exec', {
          command: 'Write-Output soak-ok',
          shell: flavor === 'windows' ? 'powershell' : 'posix',
        }),
      )
      if (hasGitBash) {
        await measure(target, 'exec:gitbash', () =>
          rpc(target, 'exec', { command: 'echo soak-ok', shell: 'gitbash' }),
        )
      }
      if (cycle % 5 === 0) {
        const payload = randomBytes(48 * 1024).toString('base64')
        const file = `${soakDir}/blob.b64`
        await measure(target, 'write_file', () => rpc(target, 'write_file', { path: file, content: payload }))
        await measure(target, 'read_file', () => rpc(target, 'read_file', { path: file }))
        await measure(target, 'stat', () => rpc(target, 'stat', { path: file }))
      }
      if (cycle % 10 === 0) {
        const job = await measure(target, 'job:start', () =>
          rpc(target, 'job_start', {
            command:
              flavor === 'windows'
                ? 'Write-Output job-ready; Start-Sleep -Seconds 20'
                : 'printf "job-ready\\n"; sleep 20',
            shell: flavor === 'windows' ? 'powershell' : 'posix',
          }),
        )
        const jobId = job.jobId
        if (jobId) {
          await measure(target, 'job:output', async () => {
            for (let i = 0; i < 20; i += 1) {
              const r = await rpc(target, 'job_output', {
                jobId,
                outOffset: 0,
                errOffset: 0,
                maxBytes: 8192,
              })
              if (String(r.stdout ?? '').includes('job-ready')) return r
              await sleep(300)
            }
            throw new Error('job-ready never appeared')
          })
          await measure(target, 'job:kill', () => rpc(target, 'job_kill', { jobId }))
        }
      }
      consecutiveFailures = 0
    } catch {
      consecutiveFailures += 1
      if (consecutiveFailures >= 5) throw new Error('5 consecutive cycles failed; aborting soak')
    }

    const now = Date.now()
    if (!lastSample || now - lastSampleAt >= opts.sample * 1000) {
      try {
        lastSample = await measure(target, 'sample', () => sample(target, flavor))
        lastSampleAt = now
        progress(lastSample, (now - firstSampleAt) / 60_000)
      } catch (error) {
        sampleBug = error instanceof Error ? error.message : String(error)
      }
    }
    await sleep(opts.interval * 1000)
  }

  // Clean up before reporting: a soak that leaves scratch files poisons the
  // next one's baseline.
  try {
    await rpc(
      target,
      'exec',
      {
        command:
          flavor === 'windows'
            ? `Remove-Item -LiteralPath ${psQuote(soakDir.replace(/\//g, '\\'))} -Recurse -Force`
            : `rm -rf ${JSON.stringify(soakDir)}`,
        shell: flavor === 'windows' ? 'powershell' : 'posix',
      },
      30_000,
    )
  } catch (error) {
    err(`cleanup failed: ${error instanceof Error ? error.message : String(error)}`)
  }

  const summary = {
    host,
    workspace,
    flavor,
    startedAt: new Date(startedAt).toISOString(),
    minutes: Number(((Date.now() - startedAt) / 60_000).toFixed(1)),
    cycles: cycle,
    failures,
    latency: Object.fromEntries([...latencies.entries()].map(([k, v]) => [k, stats(v)])),
    agents: {
      min: agentCounts.length ? Math.min(...agentCounts) : null,
      max: agentCounts.length ? Math.max(...agentCounts) : null,
      samples: agentCounts.length,
      last: lastSample?.agents ?? null,
      sampleError: sampleBug || undefined,
    },
    freeMB: lastSample?.freeMB ?? null,
    commitMB: lastSample?.commitMB ?? null,
  }
  out('')
  out(JSON.stringify(summary, null, 2))
  if (opts.json) writeFileSync(opts.json, `${JSON.stringify(summary, null, 2)}\n`)
  return failures.length === 0 ? 0 : 1
}

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => {
    stopping = true
    err(`\n${signal}: finishing the current cycle, then cleaning up`)
  })
}

let code = 0
try {
  code = await main()
} catch (error) {
  err(`soak failed: ${error instanceof Error ? error.message : String(error)}`)
  code = 1
} finally {
  await disconnectAllRemoteAgents()
}
process.exit(code)
