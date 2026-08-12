// plugin-ref-resolver 单测。
import { describe, expect, it } from 'vitest'
import {
  LOCAL_INSTALL_PENDING_COMMAND,
  mergeMcpEnv,
  resolvePluginRef,
} from '../src/business/plugin-hub/plugin-ref-resolver'

describe('resolvePluginRef', () => {
  it('npm 包名 → 待本地安装元数据', () => {
    const r = resolvePluginRef('browser-use-mcp')
    expect(r.source).toBe('npm')
    expect(r.packageName).toBe('browser-use-mcp')
    expect(r.installSpec).toBe('browser-use-mcp')
    expect(r.mcpConfig.command).toBe(LOCAL_INSTALL_PENDING_COMMAND)
    expect(r.mcpConfig.installSource).toBe('npm')
    expect(r.mcpConfig.packageRef).toBe('browser-use-mcp')
    expect(r.suggestedName).toBe('browser-use-mcp')
  })

  it('npm scoped 包 + version', () => {
    const r = resolvePluginRef('@modelcontextprotocol/server-filesystem', '1.0.0')
    expect(r.source).toBe('npm')
    expect(r.packageName).toBe('@modelcontextprotocol/server-filesystem')
    expect(r.installSpec).toBe('@modelcontextprotocol/server-filesystem@1.0.0')
    expect(r.mcpConfig.version).toBe('1.0.0')
  })

  it('npm scoped 包内嵌 version', () => {
    const r = resolvePluginRef('@scope/pkg@2.0.0')
    expect(r.installSpec).toBe('@scope/pkg@2.0.0')
    expect(r.packageName).toBe('@scope/pkg')
  })

  it('拒绝 GitHub 地址', () => {
    expect(() => resolvePluginRef('https://github.com/org/my-mcp-server')).toThrow(/GitHub/)
    expect(() => resolvePluginRef('github:acme/tools')).toThrow(/GitHub/)
  })

  it('mergeMcpEnv', () => {
    const base = resolvePluginRef('pkg').mcpConfig
    const merged = mergeMcpEnv(base, { API_KEY: 'x' })
    expect(merged.env).toEqual({ API_KEY: 'x' })
  })
})
