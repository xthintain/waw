// classify-package：安装插件时自动识别类型（skill / mcp / plugin）。
// 依据权威规范：
//  - skill：目录含 SKILL.md（必需主文件）+ 可选 references/ 等附属 md → 绑定为一个 skill。
//  - mcp：package.json 声明 mcpServers 或依赖 @modelcontextprotocol / 有可执行入口。
//  - plugin：通用 npm 包（打包一组工具/集成，无上述标记）。
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { PluginKind } from '@desktop/shared-types'
import { layerLogger } from '@desktop/shared/logger'

const log = layerLogger('classify-package', 'plugin', 'basic')

export interface ClassifyResult {
  kind: PluginKind
  /** skill 绑定的文件列表（相对路径），主 SKILL.md 在前；非 skill 为空 */
  skillFiles: string[]
  /** 是否找到可执行入口（mcp 判定用） */
  hasBinary: boolean
}

const SKILL_MAIN = ['SKILL.md', 'skill.md']
/** skill 附属文档子目录（按权威规范） */

function readJson(p: string): Record<string, unknown> | null {
  try {
    return JSON.parse(readFileSync(p, 'utf8')) as Record<string, unknown>
  } catch {
    return null
  }
}

function findSkillMain(dir: string): string | null {
  for (const f of SKILL_MAIN) {
    const p = join(dir, f)
    if (existsSync(p)) return f
  }
  return null
}

/** 递归收集 skill 目录下附属 md（references/ 等子目录 + 同目录非 SKILL.md 的 md）。 */
function collectSkillMd(dir: string, main: string): string[] {
  const files: string[] = []
  const walk = (base: string, prefix: string): void => {
    let entries: string[] = []
    try {
      entries = readdirSync(base)
    } catch {
      return
    }
    for (const e of entries) {
      const full = join(base, e)
      let isDir = false
      try {
        isDir = existsSync(full) && readdirSync(full).length >= 0
      } catch {
        isDir = false
      }
      if (isDir) {
        walk(full, prefix ? `${prefix}/${e}` : e)
      } else if (e.endsWith('.md') && e !== main) {
        files.push(prefix ? `${prefix}/${e}` : e)
      }
    }
  }
  walk(dir, '')
  return files
}

function hasMcpMarker(pkg: Record<string, unknown> | null, dir: string): boolean {
  if (pkg) {
    if (pkg['mcpServers']) return true
    const deps = pkg['dependencies'] as Record<string, unknown> | undefined
    const dev = pkg['devDependencies'] as Record<string, unknown> | undefined
    const all = { ...(deps ?? {}), ...(dev ?? {}) }
    if (
      Object.keys(all).some(
        (k) => k === '@modelcontextprotocol/sdk' || k === '@modelcontextprotocol/server',
      )
    ) {
      return true
    }
    if (pkg['bin']) return true
  }
  // node_modules 里有 mcp 相关或可执行入口
  return existsSync(join(dir, 'node_modules', '@modelcontextprotocol'))
}

/** 分类一个安装目录。 */
export function classifyPackage(dir: string): ClassifyResult {
  const main = findSkillMain(dir)
  if (main) {
    const files = [main, ...collectSkillMd(dir, main)]
    log.debug(
      { kind: 'skill', files: files.length, event: 'package.classified' },
      'package classified as skill',
    )
    return { kind: 'skill', skillFiles: files, hasBinary: false }
  }
  // plugin.json / plugins.json manifest → plugin（聚合一个插件内多个组件）
  for (const f of ['plugin.json', 'plugins.json', '.claude-plugin/plugin.json']) {
    if (existsSync(join(dir, f))) {
      log.debug({ kind: 'plugin', event: 'package.classified' }, 'package classified as plugin')
      return { kind: 'plugin', skillFiles: [], hasBinary: false }
    }
  }
  const pkg = readJson(join(dir, 'package.json'))
  if (hasMcpMarker(pkg, dir)) {
    log.debug({ kind: 'mcp', event: 'package.classified' }, 'package classified as mcp')
    return { kind: 'mcp', skillFiles: [], hasBinary: true }
  }
  log.debug(
    { kind: 'plugin', event: 'package.classified' },
    'package classified as plugin (default)',
  )
  return { kind: 'plugin', skillFiles: [], hasBinary: false }
}
