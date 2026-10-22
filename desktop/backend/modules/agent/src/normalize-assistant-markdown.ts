/** 与 web/src/lib/normalize-markdown.ts 保持同步：落盘 UI 文本前归一化 */
import { inspectTurnEnd } from '@desktop/shared-types'
import { layerLogger } from '@desktop/shared/logger'

const log = layerLogger('normalize-assistant-markdown', 'run', 'basic')

const CODE_DASH_LINE = /^(`[^`]+`(?:\s*\/\s*`[^`]+`)*)\s*[—–\-－]\s*(.+)$/
const CODE_META_DASH_LINE = /^(`[^`]+`)\s*[（(][^）)\n]+[）)]\s*[—–\-－]\s*(.+)$/
const INLINE_CODE_DASH_START =
  /`[^`]+`(?:\s*\/\s*`[^`]+`)*(?:\s*[（(][^）)\n]*[）)])?\s*[—–\-－]\s*/g

function matchCodeDashLine(trimmed: string): { head: string; desc: string } | null {
  const simple = trimmed.match(CODE_DASH_LINE)
  if (simple) return { head: simple[1]!, desc: simple[2]!.trim() }
  const full = trimmed.match(/^(`[^`]+`\s*[（(][^）)\n]+[）)])\s*[—–\-－]\s*(.+)$/)
  if (full && CODE_META_DASH_LINE.test(trimmed)) {
    return { head: full[1]!.trim(), desc: full[2]!.trim() }
  }
  return null
}

function expandInlineCodeDashOnLine(line: string): string {
  if (line.trimStart().startsWith('- ') || line.trimStart().startsWith('* ')) return line
  const matches: { index: number; len: number }[] = []
  const re = new RegExp(INLINE_CODE_DASH_START.source, 'g')
  let m: RegExpExecArray | null
  while ((m = re.exec(line)) !== null) {
    matches.push({ index: m.index, len: m[0].length })
  }
  if (matches.length < 2) return line

  const prefix = line
    .slice(0, matches[0]!.index)
    .trimEnd()
    .replace(/[：:]\s*$/, '')
  const items: string[] = []
  for (let i = 0; i < matches.length; i++) {
    const cur = matches[i]!
    const head = line
      .slice(cur.index, cur.index + cur.len)
      .replace(/\s*[—–\-－]\s*$/, '')
      .trim()
    const descStart = cur.index + cur.len
    const descEnd = i + 1 < matches.length ? matches[i + 1]!.index : line.length
    const desc = line
      .slice(descStart, descEnd)
      .trim()
      .replace(/[，,；;。]\s*$/, '')
    if (!desc) continue
    items.push(`- ${head} — ${desc}`)
  }
  if (items.length < 2) return line
  return (prefix ? `${prefix}\n\n` : '') + items.join('\n')
}

function expandInlineCodeDashToList(text: string): string {
  return text
    .split('\n')
    .map((line) => expandInlineCodeDashOnLine(line))
    .join('\n')
}

function promoteCodeDashLinesToList(text: string): string {
  const lines = text.split('\n')
  const out: string[] = []
  let i = 0
  while (i < lines.length) {
    const trimmed = lines[i]!.trim()
    const alreadyList = trimmed.startsWith('- ') || trimmed.startsWith('* ')
    const m = !alreadyList ? matchCodeDashLine(trimmed) : null
    if (m) {
      let j = i
      const block: string[] = []
      while (j < lines.length) {
        const t = lines[j]!.trim()
        if (!t) break
        if (t.startsWith('- ') || t.startsWith('* ') || t.startsWith('#')) break
        const mj = matchCodeDashLine(t)
        if (!mj) break
        block.push(`- ${mj.head} — ${mj.desc.replace(/[；;，,。]\s*$/, '')}`)
        j += 1
      }
      if (block.length >= 2) {
        if (out.length > 0 && out[out.length - 1] !== '') out.push('')
        out.push(...block)
        i = j
        continue
      }
    }
    out.push(lines[i]!)
    i += 1
  }
  return out.join('\n')
}

export function fixInlineMarkdownLayout(text: string): string {
  let s = text
  s = s.replace(/([\u{1F300}-\u{1FAFF}\u2600-\u27BF])([\u4e00-\u9fffA-Za-z])/gu, '$1\n\n$2')
  s = s.replace(/([。！？])(我(?:具备|可以|能够|会|能))/g, '$1\n\n$2')
  s = s.replace(/([：:])\s*-(?=\s+(?:[\u4e00-\u9fff]|`|\*\*))/g, '$1\n\n-')
  s = s.replace(/(?<=[\u4e00-\u9fff。！？；;])(?:\s*)-\s+(?=[\u4e00-\u9fff*`])/g, '\n- ')
  s = s.replace(
    /([\u4e00-\u9fffA-Za-z0-9）)])(有什么(?:我|您|可以)|请问|您(?:需要|想)|无论)/g,
    '$1\n\n$2',
  )
  s = s.replace(/\bAI([\u4e00-\u9fff])/g, 'AI $1')
  s = s.replace(/\bUTC([\u4e00-\u9fff])/g, 'UTC $1')
  s = s.replace(/\bURL([\u4e00-\u9fff])/g, 'URL $1')
  s = s.replace(/\bnpm([\u4e00-\u9fff])/gi, 'npm $1')
  s = s.replace(/\bMCP([\u4e00-\u9fff])/g, 'MCP $1')
  s = s.replace(/Shell([\u4e00-\u9fff])/g, 'Shell $1')
  s = s.replace(/([\u4e00-\u9fff])—([\u4e00-\u9fff])/g, '$1 — $2')
  s = expandInlineCodeDashToList(s)
  s = promoteCodeDashLinesToList(s)
  return s
}

export function normalizeAssistantMarkdown(text: string): string {
  log.debug({ len: text.length, event: 'markdown.normalize' }, 'normalize assistant markdown')
  let s = text
    .replace(/\\n/g, '\n')
    .replace(/\\t/g, '\t')
    .replace(/\\r/g, '')
    .replace(/\r\n/g, '\n')
  s = fixInlineMarkdownLayout(s)
  s = s.replace(/\n{3,}/g, '\n\n')
  return inspectTurnEnd(s).visible.trimEnd()
}
