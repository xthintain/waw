/**
 * 执行树 tag 的纯规则：标题分层检查与叶子原子性检查。
 *
 * 与 `tree.ts` 同域，只依赖 `@waw/shared-types` 的类型，不做任何 I/O。
 */
import type { DesignIssue, DesignNode } from '@waw/shared-types'

/** The tag sections the method book makes mandatory once a tag uses headings. */
const TAG_REQUIRED_SECTIONS = ['概述', '机制', '验收'] as const

export const TAG_ATOMIC_ACCEPTANCE_MAX = 1
export const TAG_ATOMIC_ARCH_PATHS_MAX = 3
export const TAG_ATOMIC_OVERVIEW_MAX = 1

const HEADING_LINE_RE = /^#{1,3}[ \t]+(.+?)[ \t]*$/
const FENCE_OPEN_RE = /^ {0,3}(`{3,}|~{3,})/
const LIST_ITEM_RE = /^([ \t]*)(?:[-*•]\s+|\d+[.)]\s+|\d+、\s*)/
const ABBREVIATIONS = new Set(['e.g', 'i.e', 'etc'])
const DOMAIN_TLDS = new Set([
  'com',
  'org',
  'net',
  'edu',
  'gov',
  'io',
  'dev',
  'app',
  'cn',
  'co',
  'info',
  'biz',
  'me',
  'tv',
  'xyz',
  'ai',
  'tech',
  'site',
  'online',
  'cc',
  'uk',
  'jp',
  'de',
  'fr',
])

interface TagLine {
  line: string
  /** True for a fence delimiter and every line inside the fenced block. */
  inFence: boolean
}

/** Tag lines annotated with fenced-code state, so `#` inside a fence is inert. */
function tagLines(tag: string): TagLine[] {
  const out: TagLine[] = []
  let fence: { char: string; length: number } | null = null
  for (const line of tag.split(/\r?\n/)) {
    if (fence) {
      out.push({ line, inFence: true })
      const closeRe = new RegExp(`^ {0,3}${fence.char}{${fence.length},}[ \\t]*$`)
      if (closeRe.test(line)) fence = null
      continue
    }
    const open = FENCE_OPEN_RE.exec(line)
    if (open) {
      const marker = open[1]!
      fence = { char: marker[0]!, length: marker.length }
      out.push({ line, inFence: true })
      continue
    }
    out.push({ line, inFence: false })
  }
  return out
}

/** Drop fenced blocks, inline code spans and URLs before counting clauses. */
function stripCodeAndUrls(body: string): string {
  return tagLines(body)
    .filter((entry) => !entry.inFence)
    .map((entry) => entry.line)
    .join('\n')
    .replace(/`+[^`\n]*?`+/g, ' ')
    .replace(/[A-Za-z][A-Za-z0-9+.-]*:\/\/\S+/g, ' ')
}

/**
 * Headed tags must carry the skill's minimum sections; free text stays legal.
 *
 * Legacy trees wrote the plan as one paragraph and the skill promises they keep
 * rendering, so the check only applies once a tag opts into headings.
 */
export function tagShapeIssue(node: DesignNode): DesignIssue | null {
  const headings = tagLines(node.tag)
    .filter((entry) => !entry.inFence)
    .map((entry) => HEADING_LINE_RE.exec(entry.line)?.[1]?.trim())
    .filter((name): name is string => name != null && name.length > 0)
  if (headings.length === 0) return null
  const missing = TAG_REQUIRED_SECTIONS.filter((name) => !headings.includes(name))
  if (missing.length === 0) return null
  return {
    nodeId: node.id,
    code: 'tag_shape',
    message: `「${node.title}」的 tag 缺少 ${missing.join('、')} 段（新写的 tag 按 概述/机制/策略/架构/边界/验收 分层；旧自由文本不受影响）`,
  }
}

export interface TagSection {
  name: string
  body: string
}

/** Split a headed tag into ordered `{ name, body }` sections (same heading regex). */
export function tagSections(tag: string): TagSection[] {
  const sections: TagSection[] = []
  let current: { name: string; lines: string[] } | null = null
  for (const entry of tagLines(tag)) {
    const heading = entry.inFence ? null : HEADING_LINE_RE.exec(entry.line)
    if (heading) {
      if (current) sections.push({ name: current.name, body: current.lines.join('\n') })
      current = { name: heading[1]!.trim(), lines: [] }
    } else if (current) {
      current.lines.push(entry.line)
    }
  }
  if (current) sections.push({ name: current.name, body: current.lines.join('\n') })
  return sections
}

/**
 * Count the deliverables a section body lists.
 *
 * Explicit top-level bullets/numbers are each one entry (nested items and
 * continuation lines belong to the previous item); without a list,
 * blank-line-separated paragraphs are the entries, so a wrapped sentence stays
 * a single one.
 */
export function sectionEntries(body: string): string[] {
  const lines = body.split(/\r?\n/)
  const items: { indent: number; text: string }[] = []
  for (const line of lines) {
    const match = LIST_ITEM_RE.exec(line)
    if (!match) continue
    const indent = (match[1] ?? '').replace(/\t/g, '    ').length
    items.push({ indent, text: line.trim() })
  }
  if (items.length > 0) {
    const top = Math.min(...items.map((item) => item.indent))
    return items.filter((item) => item.indent === top).map((item) => item.text)
  }
  return body
    .split(/\r?\n[ \t]*\r?\n/)
    .map((paragraph) => paragraph.trim())
    .filter((paragraph) => paragraph.length > 0)
}

/** Non-empty clauses separated by ASCII or full-width semicolons. */
export function clauseCount(body: string): number {
  return stripCodeAndUrls(body)
    .split(/[;；]/)
    .map((clause) => clause.trim())
    .filter((clause) => clause.length > 0).length
}

function isDomainLike(token: string): boolean {
  const host = token.split('/')[0] ?? ''
  if (!host.includes('.')) return false
  const labels = host.split('.')
  if (labels.length < 2) return false
  const tld = labels[labels.length - 1]!
  return DOMAIN_TLDS.has(tld) && labels.every((label) => /^[a-z0-9-]+$/.test(label))
}

export interface PathTokenOptions {
  /** Keep the declared casing (needed for case-sensitive filesystem lookups). */
  preserveCase?: boolean
}

/**
 * De-duplicated path/file landing points mentioned in a section body.
 *
 * Backtick spans and bare ASCII path-like tokens count; URLs, domains,
 * abbreviations (`e.g.` / `i.e.` / `etc.`), npm scope packages (`@scope/pkg`),
 * commands with spaces and plain Chinese prose do not. A trailing `:line` /
 * `#anchor`, leading `./` and Windows separators are normalised away.
 */
export function pathTokens(body: string, options: PathTokenOptions = {}): Set<string> {
  const out = new Set<string>()
  const preserveCase = options.preserveCase === true
  const add = (raw: string): void => {
    let token = raw.trim().replace(/[.,;:!?，。；：、)）\]}"'」』]+$/u, '')
    if (!token || /^[A-Za-z][A-Za-z0-9+.-]*:\/\//.test(token)) return
    token = token
      .replace(/#.*$/, '')
      .replace(/:\d+(?:[-:]\d+)*$/, '')
      .replace(/^\.\//, '')
    token = token.replace(/\\/g, '/')
    if (!token) return
    const lower = token.toLowerCase()
    if (lower.startsWith('@')) return
    if (ABBREVIATIONS.has(lower)) return
    if (isDomainLike(lower)) return
    const multiSegment = /^\/?(?:[a-z0-9_.-]+\/)+[a-z0-9_.-]+$/.test(lower) && lower.includes('/')
    const fileLike = /^[a-z0-9_-][a-z0-9_.-]*\.[a-z][a-z0-9]{0,9}$/.test(lower)
    if (multiSegment || fileLike) out.add(preserveCase ? token : lower)
  }
  for (const match of body.matchAll(/`([^`]+)`/g)) add(match[1] ?? '')
  const prose = body.replace(/[A-Za-z][A-Za-z0-9+.-]*:\/\/\S+/g, ' ')
  for (const match of prose.matchAll(
    /[A-Za-z0-9_.-]+(?:[\\/][A-Za-z0-9_.-]+)+|[A-Za-z0-9_.-]+\.[A-Za-z][A-Za-z0-9]{0,9}/g,
  )) {
    const index = match.index ?? 0
    if (index > 0 && prose[index - 1] === '@') continue
    add(match[0])
  }
  return out
}

/** Landing points declared in the tag's `## 架构` section (empty when absent). */
export function archLandingPoints(tag: string): string[] {
  const arch = tagSections(tag).find((section) => section.name === '架构')
  if (!arch) return []
  return [...pathTokens(arch.body)].sort()
}

/**
 * Same landing points, keeping the declared path casing. Filesystem lookups
 * (code digests) must use this on case-sensitive systems.
 */
export function archLandingPointsRaw(tag: string): string[] {
  const arch = tagSections(tag).find((section) => section.name === '架构')
  if (!arch) return []
  return [...pathTokens(arch.body, { preserveCase: true })].sort()
}

/**
 * A leaf capability/description tag must be an atomic plan: one delivery, one
 * acceptance goal, concentrated landing points. Non-leaves and free-text tags
 * stay exempt; a tag with a shape issue only reports `tag_shape`.
 */
export function tagAtomicityIssue(node: DesignNode, isLeaf: boolean): DesignIssue | null {
  if (!isLeaf) return null
  if (node.kind !== 'capability' && node.kind !== 'description') return null
  if (tagShapeIssue(node)) return null
  const sections = tagSections(node.tag)
  if (sections.length === 0) return null
  const firstSection = (name: string): TagSection | undefined =>
    sections.find((section) => section.name === name)
  const reasons: string[] = []
  const overview = firstSection('概述')
  if (overview) {
    const count = Math.max(sectionEntries(overview.body).length, clauseCount(overview.body))
    if (count > TAG_ATOMIC_OVERVIEW_MAX) reasons.push(`## 概述 有 ${count} 项/子句`)
  }
  const acceptance = firstSection('验收')
  if (acceptance) {
    const count = sectionEntries(acceptance.body).length
    if (count > TAG_ATOMIC_ACCEPTANCE_MAX) reasons.push(`## 验收 有 ${count} 条`)
  }
  const arch = firstSection('架构')
  if (arch) {
    const count = pathTokens(arch.body).size
    if (count > TAG_ATOMIC_ARCH_PATHS_MAX) reasons.push(`## 架构 列出 ${count} 个落点`)
  }
  if (reasons.length === 0) return null
  return {
    nodeId: node.id,
    code: 'tag_not_atomic',
    message: `「${node.title}」不是原子计划：${reasons.join('；')}。拆成多个 capability/description 叶子，或把本节点收敛为单一可验收交付`,
  }
}
