import { describe, expect, it } from 'vitest'
import {
  getPluginCommands,
  getPluginPanes,
  getPluginSlashCommands,
  getPluginSurfaces,
  getSettingsSections,
} from '../plugin/registry'
import {
  DISCOVER_PANE_ID,
  DISCOVER_PLUGIN_ID,
  DISCOVER_SURFACE_ID,
  consumePendingDiscoverRequest,
  getCachedTokenStatus,
  publishTokenStatus,
  requestDiscoverSearch,
  subscribeDiscoverRequest,
  subscribeTokenStatus,
} from './discover-store'
import './register'

describe('built-in github-discover desktop plugin', () => {
  it('registers docked pane, focus surface, /discover slash command, command, and settings section', () => {
    expect(getPluginPanes().some((p) => p.id === DISCOVER_PANE_ID && p.dock === true)).toBe(true)
    expect(getPluginSurfaces().some((s) => s.id === DISCOVER_SURFACE_ID)).toBe(true)
    expect(getPluginCommands().some((c) => c.id === 'github-discover.open')).toBe(true)
    expect(getSettingsSections().some((s) => s.pluginId === DISCOVER_PLUGIN_ID)).toBe(true)

    const slash = getPluginSlashCommands().find((s) => s.name === 'discover')
    expect(slash).toBeDefined()
    const reply = slash?.run('数据库 mcp')
    expect(reply).toContain('数据库 mcp')
    const pending = consumePendingDiscoverRequest()
    expect(pending?.query).toBe('数据库 mcp')
    expect(consumePendingDiscoverRequest()).toBeNull()
  })

  it('notifies subscribers on search requests and token status changes', () => {
    const seen: string[] = []
    const unsubReq = subscribeDiscoverRequest((req) => seen.push(req.query))
    requestDiscoverSearch('playwrigt mcp', 'mcp')
    expect(seen).toEqual(['playwrigt mcp'])
    unsubReq()
    consumePendingDiscoverRequest()

    const tokenEvents: Array<boolean | undefined> = []
    const unsubTok = subscribeTokenStatus((st) => tokenEvents.push(st?.configured))
    publishTokenStatus({
      configured: true,
      source: 'file',
      tokenHint: 'ghp_••••abcd',
      hasFileToken: true,
      login: 'octocat',
      valid: true,
    })
    expect(getCachedTokenStatus()?.login).toBe('octocat')
    expect(tokenEvents).toEqual([true])
    publishTokenStatus(null)
    unsubTok()
  })
})
