/**
 * The long-poll hub's contract, without an HTTP server in the way.
 *
 * The transport tests that matter at this level are the ones a caller depends
 * on: an answer reaches exactly the call that asked for it, a poll that finds
 * nothing returns an empty batch instead of hanging, and an agent that goes away
 * fails the calls aiming at it rather than leaving them to time out one by one.
 */
import { describe, expect, it } from 'vitest'
import { RemoteAgentHub, RemoteHubError } from './hub.js'

/** Reach the sweep without making the test wait for its interval. */
function expire(hub: RemoteAgentHub): void {
  ;(hub as unknown as { expire: () => void }).expire()
}

describe('RemoteAgentHub', () => {
  it('registers an agent and reports it as online', () => {
    const hub = new RemoteAgentHub()
    expect(hub.register({ agentId: 'pod-a', token: 't', workspace: '/w', hostname: 'h' })).toEqual({
      ok: true,
    })
    const online = hub.listOnline()
    expect(online).toHaveLength(1)
    expect(online[0]).toMatchObject({
      agentId: 'pod-a',
      workspace: '/w',
      hostname: 'h',
      pending: 0,
    })
    hub.dispose()
  })

  it('refuses an empty agent id', () => {
    const hub = new RemoteAgentHub()
    expect(hub.register({ agentId: '  ' }).ok).toBe(false)
    hub.dispose()
  })

  it('delivers a queued call to a poll and resolves it with the reply', async () => {
    const hub = new RemoteAgentHub()
    hub.register({ agentId: 'a', token: 'secret' })

    const call = hub.call('a', 'ping', { x: 1 })
    const batch = await hub.poll('a', 'secret', 50)
    expect(batch).toHaveLength(1)
    expect(batch[0]?.method).toBe('ping')
    expect(batch[0]?.token).toBe('secret')
    expect(batch[0]?.params).toEqual({ x: 1 })

    hub.reply('a', 'secret', [{ id: batch[0]!.id, ok: true, result: { pong: true } }])
    await expect(call).resolves.toMatchObject({ ok: true, result: { pong: true } })
    hub.dispose()
  })

  it('wakes an already-waiting poll when a call arrives', async () => {
    const hub = new RemoteAgentHub()
    hub.register({ agentId: 'a', token: 't' })

    const polling = hub.poll('a', 't', 1_000)
    await new Promise((r) => setTimeout(r, 5))
    const call = hub.call('a', 'stat', { path: '/' })
    const batch = await polling
    expect(batch.map((r) => r.method)).toEqual(['stat'])
    hub.reply('a', 't', [{ id: batch[0]!.id, ok: true }])
    await call
    hub.dispose()
  })

  it('returns an empty batch when the poll wait expires', async () => {
    const hub = new RemoteAgentHub()
    hub.register({ agentId: 'a', token: 't' })
    await expect(hub.poll('a', 't', 10)).resolves.toEqual([])
    hub.dispose()
  })

  it('refuses a mismatched per-agent token', async () => {
    const hub = new RemoteAgentHub()
    hub.register({ agentId: 'a', token: 'secret' })
    await expect(hub.poll('a', 'wrong', 10)).rejects.toBeInstanceOf(RemoteHubError)
    expect(() => hub.reply('a', 'wrong', [])).toThrow(RemoteHubError)
    hub.dispose()
  })

  it('rejects a call to an unregistered agent', async () => {
    const hub = new RemoteAgentHub()
    await expect(hub.call('nobody', 'ping')).rejects.toThrow('remote agent offline: nobody')
    hub.dispose()
  })

  it('times out a call the agent never answers, and does not deliver it later', async () => {
    const hub = new RemoteAgentHub()
    hub.register({ agentId: 'a', token: 't' })
    await expect(hub.call('a', 'ping', {}, { timeoutMs: 10 })).rejects.toThrow('rpc timeout: ping')
    await expect(hub.poll('a', 't', 10)).resolves.toEqual([])
    hub.dispose()
  })

  it('aborts a queued call and withdraws it from the queue', async () => {
    const hub = new RemoteAgentHub()
    hub.register({ agentId: 'a', token: 't' })
    const abort = new AbortController()
    const call = hub.call('a', 'ping', {}, { signal: abort.signal })
    abort.abort()
    await expect(call).rejects.toThrow('aborted')
    await expect(hub.poll('a', 't', 10)).resolves.toEqual([])
    hub.dispose()
  })

  it('keeps the queue but releases the old poll when an agent re-registers', async () => {
    const hub = new RemoteAgentHub()
    hub.register({ agentId: 'a', token: 't' })
    const polling = hub.poll('a', 't', 1_000)
    await new Promise((r) => setTimeout(r, 5))
    expect(hub.register({ agentId: 'a', token: 't', hostname: 'again' })).toEqual({ ok: true })
    // The replaced poll returns empty rather than being left to its timeout.
    await expect(polling).resolves.toEqual([])
    // A call queued after the re-register is still waiting for the next poll,
    // not lost with the old connection.
    const call = hub.call('a', 'ping')
    const batch = await hub.poll('a', 't', 50)
    expect(batch.map((r) => r.method)).toEqual(['ping'])
    hub.reply('a', 't', [{ id: batch[0]!.id, ok: true }])
    await call
    expect(hub.get('a')?.hostname).toBe('again')
    hub.dispose()
  })

  it('counts a reply for an unknown request instead of failing the batch', () => {
    const hub = new RemoteAgentHub()
    hub.register({ agentId: 'a', token: 't' })
    expect(hub.reply('a', 't', [{ id: 'ghost', ok: true }])).toEqual({
      accepted: 0,
      rejected: 1,
    })
    hub.dispose()
  })

  it('fails in-flight calls when the agent disconnects', async () => {
    const hub = new RemoteAgentHub()
    hub.register({ agentId: 'a', token: 't' })
    const call = hub.call('a', 'ping')
    await hub.poll('a', 't', 10)
    expect(hub.disconnect('a')).toBe(true)
    await expect(call).rejects.toThrow('remote agent offline: a')
    expect(hub.get('a')).toBeUndefined()
    hub.dispose()
  })

  it('drops an agent that stopped polling and fails its calls', async () => {
    let clock = 1_000
    const hub = new RemoteAgentHub({ now: () => clock, offlineAfterMs: 100 })
    hub.register({ agentId: 'a', token: 't' })
    const call = hub.call('a', 'ping')
    clock += 101
    expire(hub)
    await expect(call).rejects.toThrow('remote agent offline: a')
    await expect(hub.poll('a', 't', 10)).rejects.toThrow('remote agent offline: a')
    hub.dispose()
  })

  it('dispose fails every outstanding call', async () => {
    const hub = new RemoteAgentHub()
    hub.register({ agentId: 'a', token: 't' })
    const call = hub.call('a', 'ping')
    hub.dispose()
    await expect(call).rejects.toThrow('hub disposed')
  })
})
