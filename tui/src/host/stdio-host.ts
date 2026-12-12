/**
 * Stdio JSON-line host (one JSON object per line on stdin/stdout).
 * Same kernel as http-host; for Tauri/sidecar spawn later.
 */
import { createInterface } from 'node:readline'
import { createHostSession } from './session.js'
import { applyHostEnv } from './host-env.js'
import type { HostInbound, HostOutbound } from './protocol.js'
import type { Reasoning } from '../ui-state/model.js'

applyHostEnv()

function write(msg: HostOutbound): void {
  process.stdout.write(`${JSON.stringify(msg)}\n`)
}

// No `bdy` port here: this host does not create a bdy-core child (nothing in
// the stdio protocol manages its lifetime), so `bdy::*` answers that the host is
// unwired rather than starting a process nobody would stop.
const session = createHostSession()
session.subscribe((event) => write({ type: 'event', event }))

void session.ready.then(() => write({ type: 'ready' }))

const rl = createInterface({ input: process.stdin, crlfDelay: Infinity })

rl.on('line', (line) => {
  const trimmed = line.trim()
  if (!trimmed) return
  let msg: HostInbound
  try {
    msg = JSON.parse(trimmed) as HostInbound
  } catch {
    write({ type: 'error', message: 'invalid json' })
    return
  }

  void (async () => {
    await session.ready
    switch (msg.type) {
      case 'ping':
        write({ type: 'pong' })
        return
      case 'run':
        session.feed.run(msg.prompt)
        write({ type: 'ok', op: 'run' })
        return
      case 'queue':
        session.feed.queue(msg.text)
        write({ type: 'ok', op: 'queue' })
        return
      case 'respond':
        session.feed.respond(msg.id, msg.answer)
        write({ type: 'ok', op: 'respond' })
        return
      case 'cancel':
        session.feed.cancel()
        write({ type: 'ok', op: 'cancel' })
        return
      case 'new_session':
        session.feed.newSession?.()
        write({ type: 'ok', op: 'new_session' })
        return
      case 'compact': {
        const report = session.feed.compact?.() ?? null
        write({ type: 'ok', op: 'compact', result: report })
        return
      }
      case 'set_reasoning':
        session.feed.setReasoning?.(msg.effort as Reasoning)
        write({ type: 'ok', op: 'set_reasoning' })
        return
      case 'set_module': {
        const result = session.feed.setModuleEnabled?.(msg.id, msg.enabled)
        write({ type: 'ok', op: 'set_module', result })
        return
      }
      default:
        write({ type: 'error', message: `unknown type`, op: (msg as { type?: string }).type })
    }
  })().catch((err) => {
    write({
      type: 'error',
      message: err instanceof Error ? err.message : String(err),
    })
  })
})

process.on('SIGINT', () => {
  void session.dispose().finally(() => process.exit(0))
})
