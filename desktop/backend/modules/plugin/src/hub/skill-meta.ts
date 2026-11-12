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
    const meta = parseSkillFrontmatterText(text)
    if (!meta) return undefined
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

/**
 * 解析 SKILL.md frontmatter 的 name / description（纯文本，供本地文件与 GitHub 原文共用）。
 * 支持 YAML 折叠/字面块（`description: >` / `|`），至少不会把 `>` 当成描述。
 */
export function parseSkillFrontmatterText(text: string): SkillMeta | null {
  const m = /^---\r?\n([\s\S]*?)\r?\n---/.exec(text)
  if (!m?.[1]) return null
  const lines = m[1].split(/\r?\n/)
  const values: Record<string, string> = {}
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!
    if (/^\s/.test(line)) continue // 属于上一块的缩进行
    const idx = line.indexOf(':')
    if (idx <= 0) continue
    const key = line.slice(0, idx).trim()
    let val = line.slice(idx + 1).trim()
    if (/^[>|][+-]?$/.test(val)) {
      const block: string[] = []
      while (i + 1 < lines.length && (lines[i + 1]!.trim() === '' || /^\s/.test(lines[i + 1]!))) {
        block.push(lines[++i]!.trim())
      }
      val = block.join(val.startsWith('|') ? '\n' : ' ').trim()
    }
    const quoted = /^["'](.*)["']$/.exec(val)
    if (quoted) val = quoted[1]!
    if (val) values[key] = val
  }
  const meta: SkillMeta = {}
  if (values.name) meta.name = values.name
  if (values.description) meta.description = values.description
  return meta
}
