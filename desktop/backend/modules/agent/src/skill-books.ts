/**
 * 随包技能书：服务自带的 Markdown 知识文档（`<包根>/skills/<id>/SKILL.md`）。
 *
 * 与 plugin-hub 的「skill」不是一回事：那里的 skill 是用户安装态（进 DB/UI，
 * 供前端 `$skill` 面板使用，路径在 data/plugins 下，模型的文件工具无权读）。
 * 这里的书随服务发布、只读、不登记，模型通过 `skill::read { id }` 直接读。
 *
 * 书是散文，所以放 Markdown 而不是模板字符串；`tsc` 不拷贝 assets，因此按
 * 包根定位：`src/…`（vitest）与 `dist/…`（构建产物）向上走都能找到同一目录。
 */
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { dirname, join, resolve, sep } from 'node:path'
import { parseSkillFrontmatterText } from '@desktop/plugin/hub/skill-meta'
import { layerLogger } from '@desktop/shared/logger'

const log = layerLogger('skill-books', 'run', 'basic')

export const SKILL_BOOK_FILE = 'SKILL.md'
/** 单本上限：与 plugin-hub 的 SKILL.md 读取上限同量级，防呆不防敌。 */
const SKILL_FILE_MAX_BYTES = 256 * 1024
/** id 只允许 kebab-case，既是契约也是路径穿越的第一道闸。 */
const SKILL_ID_RE = /^[a-z0-9][a-z0-9-]*$/

export interface SkillBook {
  id: string
  name: string
  description?: string
}

let cachedDir: string | null | undefined
let warnedMissing = false

function isSkillBooksDir(dir: string): boolean {
  try {
    if (!statSync(dir).isDirectory()) return false
    return readdirSync(dir, { withFileTypes: true }).some(
      (e) => e.isDirectory() && existsSync(join(dir, e.name, SKILL_BOOK_FILE)),
    )
  } catch {
    return false
  }
}

function walkForPackageSkills(start: string): string | null {
  let dir = start
  for (let i = 0; i < 6; i += 1) {
    const pkgPath = join(dir, 'package.json')
    if (existsSync(pkgPath)) {
      try {
        const parsed = JSON.parse(readFileSync(pkgPath, 'utf8')) as { name?: unknown }
        if (parsed.name === '@waw/agent-service') {
          const skills = join(dir, 'skills')
          return isSkillBooksDir(skills) ? skills : null
        }
      } catch {
        // package.json 不可读不是这里的问题，继续向上走。
      }
    }
    const parent = dirname(dir)
    if (parent === dir) break
    dir = parent
  }
  return null
}

/**
 * 随包技能书目录，找不到返回 null（例如打包时漏了 assets）。
 * null 不致命：只是没有书可读，服务照常启动。
 */
export function resolveSkillBooksDir(): string | null {
  const override = process.env.WAW_AGENT_SKILLS_DIR?.trim()
  if (override) return isSkillBooksDir(override) ? override : null

  if (cachedDir !== undefined) return cachedDir

  // CommonJS 下有 __dirname；vitest（ESM）下没有，用 cwd 候选兜底。
  const fromModule =
    typeof __dirname === 'string' && __dirname ? walkForPackageSkills(__dirname) : null
  const candidates = [
    fromModule,
    join(process.cwd(), 'skills'),
    join(process.cwd(), 'services', 'agent-service', 'skills'),
  ]
  const found = candidates.find((c) => c !== null && isSkillBooksDir(c)) ?? null
  if (!found && !warnedMissing) {
    warnedMissing = true
    log.warn({ event: 'skill_books.missing', dirs: candidates }, 'shipped skill books not found')
  }
  cachedDir = found
  return found
}

/** 清空目录缓存（测试用；运行时书不变，不需要）。 */
export function resetSkillBooksDirCache(): void {
  cachedDir = undefined
  warnedMissing = false
}

/** 列出可读的书；坏书跳过，不拖垮其它书。 */
export function listSkillBooks(): SkillBook[] {
  const dir = resolveSkillBooksDir()
  if (!dir) return []
  const books: SkillBook[] = []
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (!entry.isDirectory() || !SKILL_ID_RE.test(entry.name)) continue
    const file = join(dir, entry.name, SKILL_BOOK_FILE)
    try {
      if (!statSync(file).isFile() || statSync(file).size > SKILL_FILE_MAX_BYTES) continue
      const meta = parseSkillFrontmatterText(readFileSync(file, 'utf8'))
      books.push({
        id: entry.name,
        name: meta?.name?.trim() || entry.name,
        ...(meta?.description?.trim() ? { description: meta.description.trim() } : {}),
      })
    } catch {
      continue
    }
  }
  return books.sort((a, b) => a.id.localeCompare(b.id))
}

export type ReadSkillBookResult =
  { ok: true; book: SkillBook; text: string } | { ok: false; error: string }

/** 按 id 读一本书；只允许已发布的书，不接受任意路径。 */
export function readSkillBook(id: string): ReadSkillBookResult {
  const trimmed = id.trim()
  if (!SKILL_ID_RE.test(trimmed)) return { ok: false, error: `invalid skill id: ${id}` }
  const dir = resolveSkillBooksDir()
  if (!dir) return { ok: false, error: 'shipped skill books are not available in this build' }

  const book = listSkillBooks().find((b) => b.id === trimmed)
  if (!book) {
    const ids = listSkillBooks().map((b) => b.id)
    return { ok: false, error: `unknown skill id: ${trimmed} (available: ${ids.join(', ')})` }
  }

  const file = resolve(dir, trimmed, SKILL_BOOK_FILE)
  if (!file.startsWith(resolve(dir) + sep)) {
    return { ok: false, error: `invalid skill id: ${id}` }
  }
  try {
    const stat = statSync(file)
    if (!stat.isFile() || stat.size > SKILL_FILE_MAX_BYTES) {
      return { ok: false, error: `skill book unavailable: ${trimmed}` }
    }
    return { ok: true, book, text: readFileSync(file, 'utf8') }
  } catch {
    return { ok: false, error: `skill book unavailable: ${trimmed}` }
  }
}

/** 系统提示里的技能书索引（名称 + id + 一句话说明）。 */
export function formatSkillBooksSection(): string {
  const books = listSkillBooks()
  if (books.length === 0) return ''
  const lines = [
    '## 技能书（skill::read）',
    '- 需要时用 `skill::read { id }` 读正文；只读当前阶段那一本，读完按书里的步骤做。',
  ]
  for (const b of books) {
    lines.push(`- \`${b.id}\` — ${b.description ?? b.name}`)
  }
  return lines.join('\n')
}
