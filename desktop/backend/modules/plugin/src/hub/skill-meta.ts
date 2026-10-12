// 读取 skill 目录 SKILL.md 的 frontmatter（name/description），用于登记与刷新展示。
// skill 定位为「文档/知识」：模型通过 $skill 读取 path 下文档，不注册工具。
import { existsSync, readFileSync } from 'node:fs'
import { dirname, isAbsolute, resolve } from 'node:path'
import { layerLogger } from '@desktop/shared/logger'

const log = layerLogger('skill-meta', 'plugin', 'basic')

export interface SkillMeta {
  name?: string
  description?: string
}

const CANDIDATE_FILES = ['SKILL.md', 'skill.md', 'README.md']

/** 从 skill 目录/SKILL.md 路径解析 frontmatter。解析失败返回 undefined，不抛错。 */
export function readSkillFrontmatter(pathOrDir: string): SkillMeta | undefined {
  const p = pathOrDir?.trim()
  if (!p) return undefined
  try {
    const resolved = isAbsolute(p) ? p : resolve(process.cwd(), p)
    const mdPath = findMarkdown(resolved)
    if (!mdPath) return undefined
    const text = readFileSync(mdPath, 'utf8')
    const front = parseFrontmatter(text)
    if (!front) return undefined
    const meta: SkillMeta = {}
    if (typeof front.name === 'string' && front.name.trim()) {
      meta.name = front.name.trim()
    }
    if (typeof front.description === 'string' && front.description.trim()) {
      meta.description = front.description.trim()
    }
    log.debug({ path: mdPath, name: meta.name, event: 'skill_meta.read' }, 'skill frontmatter read')
    return meta
  } catch {
    return undefined
  }
}

function findMarkdown(p: string): string | null {
  // 如果直接指向文件
  if (existsSync(p) && (p.endsWith('.md') || p.endsWith('.mdx'))) {
    return p
  }
  // 指向目录：尝试候选文件名
  if (existsSync(p)) {
    for (const f of CANDIDATE_FILES) {
      const candidate = resolve(p, f)
      if (existsSync(candidate)) return candidate
    }
    return null
  }
  // 指向不存在的路径：可能父目录 + SKILL.md
  const parent = dirname(p)
  for (const f of CANDIDATE_FILES) {
    const candidate = resolve(parent, f)
    if (existsSync(candidate)) return candidate
  }
  return null
}

function parseFrontmatter(text: string): Record<string, unknown> | null {
  const m = /^---\r?\n([\s\S]*?)\r?\n---/.exec(text)
  if (!m || !m[1]) return null
  const body = m[1]
  const out: Record<string, unknown> = {}
  for (const line of body.split(/\r?\n/)) {
    const idx = line.indexOf(':')
    if (idx <= 0) continue
    const key = line.slice(0, idx).trim()
    let val: unknown = line.slice(idx + 1).trim()
    // 字符串值去掉引号
    if (val === '') continue
    const quoted = /^["'](.+)["']$/.exec(String(val))
    if (quoted) val = quoted[1]
    if (key) out[key] = val
  }
  return Object.keys(out).length ? out : null
}
