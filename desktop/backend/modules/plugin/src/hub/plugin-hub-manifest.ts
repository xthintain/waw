// 读取插件目录的 package.json / manifest 摘要。
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

export function readPluginManifest(dir: string): { name?: string; description?: string } | null {
  const candidates = [
    join(dir, '.claude-plugin', 'plugin.json'),
    join(dir, 'plugin.json'),
    join(dir, 'plugins.json'),
  ]
  for (const p of candidates) {
    if (!existsSync(p)) continue
    try {
      const d = JSON.parse(readFileSync(p, 'utf8')) as Record<string, unknown>
      return {
        name: typeof d.name === 'string' ? d.name : undefined,
        description: typeof d.description === 'string' ? d.description : undefined,
      }
    } catch {
      return null
    }
  }
  return null
}
