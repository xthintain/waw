import { EventEmitter } from 'node:events'
import type { IncomingMessage, Server } from 'node:http'
import { describe, expect, it } from 'vitest'
import { attachAgentWsProxy } from '../src/shared/proxy-agent-ws'
import { redactUrlPath } from '../src/shared/redact-url'

describe('redactUrlPath', () => {
  it('strips query and hash while keeping the pathname', () => {
    expect(redactUrlPath('/agent?token=eyJhbGciOiJIUzI1NiJ9.payload.sig&x=1')).toBe('/agent')
    expect(redactUrlPath('/agent?access_token=secret#frag')).toBe('/agent')
    expect(redactUrlPath('/agent')).toBe('/agent')
    expect(redactUrlPath('')).toBe('')
  })
})

describe('attachAgentWsProxy log redaction', () => {
  it('never logs an access token from the upgrade URL', async () => {
    const token = 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJ1MSJ9.signature'
    const server = new EventEmitter() as unknown as Server
    const entries: Array<{ level: string; fields: Record<string, unknown> }> = []
    let resolveError: (() => void) | undefined
    const errorLogged = new Promise<void>((resolve) => {
      resolveError = resolve
    })
    attachAgentWsProxy(server, 'http://127.0.0.1:1', {
      info: (fields) => {
        entries.push({ level: 'info', fields })
      },
      error: (fields) => {
        entries.push({ level: 'error', fields })
        resolveError?.()
      },
    })

    const socket = { destroy: () => undefined }
    const req = {
      url: `/agent?token=${token}`,
      headers: {},
      method: 'GET',
    } as unknown as IncomingMessage
    ;(server as unknown as EventEmitter).emit('upgrade', req, socket, Buffer.alloc(0))

    await Promise.race([errorLogged, new Promise<void>((resolve) => setTimeout(resolve, 2000))])

    expect(entries.length).toBeGreaterThanOrEqual(1)
    expect(entries[0]?.fields.path).toBe('/agent')
    const serialized = JSON.stringify(entries)
    expect(serialized).not.toContain(token)
    expect(serialized).not.toContain('eyJ')
    const failed = entries.find((entry) => entry.fields.event === 'agentWs.upgrade.failed')
    if (failed) expect(failed.fields.path).toBe('/agent')
  })
})
