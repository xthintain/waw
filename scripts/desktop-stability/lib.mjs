// Shared driver for the desktop stability scenarios.
//
// Everything is driven over the host's real HTTP/SSE surface, so a scenario
// exercises the same code path the desktop app does. Paths and ports come from
// the environment so a run never touches the developer's own host:
//
//   STAB_DIR        scratch root (config dir, workspace, logs)  [/tmp/waw-desktop-stability]
//   STAB_REPO       checkout that holds tui/dist                 [process.cwd()]
//   STAB_HOST_PORT  host port                                    [5301]
//   STAB_LLM_PORT   fake endpoint port                           [5302]
//   STAB_HOST_PID   pid of a host this process must not spawn    [read from logs/host.pid]
import { spawn } from 'node:child_process'
import { openSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { TextDecoder } from 'node:util'

export const REPO = process.env.STAB_REPO || process.cwd()
export const STAB_DIR = process.env.STAB_DIR || '/tmp/waw-desktop-stability'
export const HOST_PORT = Number(process.env.STAB_HOST_PORT || 5301)
export const LLM_PORT = Number(process.env.STAB_LLM_PORT || 5302)
export const BASE = `http://127.0.0.1:${HOST_PORT}`
export const LLM_BASE = `http://127.0.0.1:${LLM_PORT}/v1`

export const cfgDir = () => join(STAB_DIR, 'cfg')
export const workDir = () => join(STAB_DIR, 'work')
export const logDir = () => join(STAB_DIR, 'logs')
export const sessionFile = (id) => join(cfgDir(), 'sessions', `${id}.jsonl`)
export const pidFile = () => join(logDir(), 'host.pid')

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

export async function post(path, body, timeoutMs = 30000) {
  const ctl = new AbortController()
  const timer = setTimeout(() => ctl.abort(), timeoutMs)
  try {
    const res = await fetch(`${BASE}${path}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body ?? {}),
      signal: ctl.signal,
    })
    const text = await res.text()
    let json = null
    try {
      json = JSON.parse(text)
    } catch {
      json = text
    }
    return { status: res.status, ok: res.ok, body: json }
  } finally {
    clearTimeout(timer)
  }
}

export async function getJson(path, timeoutMs = 15000) {
  const ctl = new AbortController()
  const timer = setTimeout(() => ctl.abort(), timeoutMs)
  try {
    const res = await fetch(`${BASE}${path}`, { signal: ctl.signal })
    return { status: res.status, body: await res.json().catch(() => null) }
  } finally {
    clearTimeout(timer)
  }
}

/**
 * The SSE stream. `after` is the cursor the desktop sends on reconnect;
 * `after = -1` means "from now on". Frames keep their `seq`, so a scenario can
 * assert there are no duplicates and no holes.
 */
export async function createEvents(after = 0) {
  const frames = []
  const listeners = new Set()
  const ctl = new AbortController()
  const res = await fetch(`${BASE}/events?after=${after}`, {
    headers: { accept: 'text/event-stream' },
    signal: ctl.signal,
  })
  if (!res.ok || !res.body) throw new Error(`events failed: ${res.status}`)
  void (async () => {
    const reader = res.body.getReader()
    const decoder = new TextDecoder()
    let buffer = ''
    try {
      for (;;) {
        const { value, done } = await reader.read()
        if (done) break
        buffer += decoder.decode(value, { stream: true })
        let idx
        while ((idx = buffer.indexOf('\n\n')) >= 0) {
          const block = buffer.slice(0, idx)
          buffer = buffer.slice(idx + 2)
          let seq = null
          let data = null
          for (const line of block.split('\n')) {
            if (line.startsWith('id:')) seq = Number(line.slice(3).trim())
            else if (line.startsWith('data:')) data = line.slice(5).trim()
          }
          if (!data) continue
          let event
          try {
            event = JSON.parse(data)
          } catch {
            continue
          }
          const frame = { seq, event, at: Date.now() }
          frames.push(frame)
          for (const cb of [...listeners]) cb(frame)
        }
      }
    } catch {
      /* the scenario closed it */
    } finally {
      for (const cb of [...listeners])
        cb({ seq: null, event: { type: '__closed' }, at: Date.now() })
    }
  })()

  // The bootstrap snapshot is written before we are subscribed: wait for its end.
  await new Promise((resolve, reject) => {
    const deadline = Date.now() + 15000
    const timer = setInterval(() => {
      if (frames.some((f) => f.event.type === 'host' && f.event.bootstrap === 'done')) {
        clearInterval(timer)
        resolve()
      } else if (Date.now() > deadline) {
        clearInterval(timer)
        reject(new Error('bootstrap timeout'))
      }
    }, 20)
  })

  return {
    frames,
    get lastSeq() {
      return frames.reduce((m, f) => (f.seq && f.seq > m ? f.seq : m), 0)
    },
    close() {
      ctl.abort()
    },
    waitFor(pred, timeoutMs = 180000, fromIndex = 0) {
      // Callers say "look only at the last N frames" as `length - N`, which goes
      // negative on a young stream (a scenario run on a freshly started host,
      // where there is no earlier scenario's replay behind it). Clamp instead of
      // handing `pred` an undefined frame.
      const start = Math.max(0, fromIndex)
      for (let i = start; i < frames.length; i += 1) {
        if (pred(frames[i])) return Promise.resolve(frames[i])
      }
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          listeners.delete(cb)
          reject(new Error('waitFor timeout'))
        }, timeoutMs)
        const cb = (frame) => {
          if (pred(frame)) {
            clearTimeout(timer)
            listeners.delete(cb)
            resolve(frame)
          }
        }
        listeners.add(cb)
      })
    },
  }
}

export const scoped = (frame, sessionId) =>
  !sessionId || !frame.event.sessionId || frame.event.sessionId === sessionId

export const textOf = (frames) =>
  frames
    .filter((f) => f.event.type === 'block' && f.event.block?.kind === 'text')
    .map((f) => f.event.block.text)
    .join('')

/** Send a turn and wait for its `run_ended`; returns timings and its frames. */
export async function runTurn(events, sessionId, prompt, opts = {}) {
  const from = events.frames.length
  const t0 = Date.now()
  const res = await post('/run', { sessionId, prompt })
  if (res.status !== 200) return { ok: false, status: res.status, body: res.body, t0 }
  let end
  try {
    end = await events.waitFor(
      (f) => (f.event.type === 'run_ended' && scoped(f, sessionId)) || f.event.type === '__closed',
      opts.timeoutMs ?? 180000,
      from,
    )
  } catch (err) {
    return { ok: false, error: String(err), t0, frames: events.frames.slice(from) }
  }
  const mine = events.frames.slice(from)
  const firstText = mine.find(
    (f) => f.event.type === 'block' && f.event.block?.kind === 'text' && f.event.block.text,
  )
  const text = textOf(mine)
  return {
    ok: true,
    outcome: end.event.outcome ?? 'closed',
    reason: end.event.reason,
    t0,
    elapsedMs: Date.now() - t0,
    firstTokenMs: firstText ? firstText.at - t0 : null,
    text,
    errors: mine.filter((f) => f.event.type === 'error').map((f) => f.event.message),
    interrupted: mine.find((f) => f.event.type === 'interrupted')?.event?.reason ?? null,
    stats: mine
      .filter((f) => f.event.type === 'context_stats')
      .map(({ event: e }) => ({
        used: e.usedTokens,
        limit: e.limitTokens,
        threshold: e.thresholdTokens,
        compressed: e.compressed,
        compressing: e.compressing,
        blocking: e.blocking,
        reason: e.reason,
      })),
    frames: mine,
  }
}

export async function newSession(title) {
  const created = await post('/new-session', { title })
  return created.body.id
}

// ── host process control ───────────────────────────────────────────────────
export function hostEnv(extra = {}) {
  return {
    ...process.env,
    TUI_CONFIG_DIR: cfgDir(),
    WAW_WS_ROOT: workDir(),
    WAW_TUI_HOST_PORT: String(HOST_PORT),
    WAW_LLM_MODEL: 'fake-1',
    WAW_LLM_BASE_URL: LLM_BASE,
    WAW_LLM_API_KEY: 'sk-test',
    WAW_LLM_WIRE_FORMAT: 'openai_chat',
    WAW_LLM_CONTEXT_TOKENS: '60000',
    ...extra,
  }
}

/** Start a host in the background; its pid is written where every scenario reads it. */
export function startHost(extraEnv = {}) {
  const out = openSync(join(logDir(), 'host.out'), 'a')
  const child = spawn('node', ['tui/dist/host/http-host-entry.js'], {
    cwd: REPO,
    env: hostEnv(extraEnv),
    detached: true,
    stdio: ['ignore', out, out],
  })
  child.unref()
  writeFileSync(pidFile(), String(child.pid))
  return child.pid
}

export function hostPid() {
  if (process.env.STAB_HOST_PID) return Number(process.env.STAB_HOST_PID)
  return Number(readFileSync(pidFile(), 'utf8'))
}

export function hostAlive(pid) {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

export function rssMb(pid) {
  const m = /VmRSS:\s+(\d+)\s+kB/.exec(readFileSync(`/proc/${pid}/status`, 'utf8'))
  return m ? Math.round(Number(m[1]) / 1024) : null
}

export async function waitHostUp(deadlineMs = 25000) {
  const until = Date.now() + deadlineMs
  for (;;) {
    try {
      const res = await fetch(`${BASE}/health`)
      if (res.ok) return await res.json()
    } catch {
      /* not up yet */
    }
    if (Date.now() > until) throw new Error('host did not come up')
    await sleep(200)
  }
}

export async function waitHostDown(deadlineMs = 15000) {
  const until = Date.now() + deadlineMs
  for (;;) {
    try {
      const res = await fetch(`${BASE}/health`)
      if (!res.ok) return true
    } catch {
      return true
    }
    if (Date.now() > until) return false
    await sleep(100)
  }
}
