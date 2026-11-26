/** 助手 Markdown 展示前归一化：修复模型输出的字面量转义、行内列表与段落粘连 */
import { stripToolJsonArtifacts } from './tool-output-sanitize'

const LABEL_LINE = /^([\u4e00-\u9fffA-Za-z][\u4e00-\u9fffA-Za-z0-9]{0,15})[：:](.+)$/

/** 分隔符：em/en dash、ASCII/全角连字符、Unicode minus、中英文冒号 */
const CODE_SEP = '[—–\\-－−：:]'

/** `` `echo` — 描述 `` 或 `` `a` / `b` — 描述 `` */
const CODE_DASH_LINE = new RegExp(`^(\`[^\`]+\`(?:\\s*/\\s*\`[^\`]+\`)*)\\s*${CODE_SEP}\\s*(.+)$`)

/** `` `mcp-memory`（`@pkg`，v1）— 描述 `` */
const CODE_META_DASH_LINE = new RegExp(
  `^(\`[^\`]+\`)\\s*[（(][^）)\\n]+[）)]\\s*${CODE_SEP}\\s*(.+)$`,
)

/**
 * 同一行内多个「`code` — 描述」起点（可含 `a` / `b`，或名称后括号元信息）。
 * 用于把模型挤成一段的工具清单拆成真正的列表行。
 */
const INLINE_CODE_DASH_START = new RegExp(
  `\`[^\`]+\`(?:\\s*/\\s*\`[^\`]+\`)*(?:\\s*[（(][^）)\\n]*[）)])?\\s*${CODE_SEP}\\s*`,
  'g',
)

/** 连续「短标签：描述」行提升为 GFM 无序列表 */
export function promoteColonLinesToList(text: string): string {
  const lines = text.split('\n')
  const out: string[] = []
  let i = 0
  while (i < lines.length) {
    const trimmed = lines[i]!.trim()
    const m = trimmed.match(LABEL_LINE)
    const alreadyList = trimmed.startsWith('- ') || trimmed.startsWith('* ')
    if (m && !alreadyList && !/^https?:/i.test(m[2]!.trim())) {
      let j = i
      const block: string[] = []
      while (j < lines.length) {
        const t = lines[j]!.trim()
        if (!t) break
        if (t.startsWith('- ') || t.startsWith('* ') || t.startsWith('#')) break
        const mj = t.match(LABEL_LINE)
        if (!mj) break
        if (/^\d+$/.test(mj[1]!)) break
        if (/^https?:/i.test(mj[2]!.trim())) break
        block.push(`- **${mj[1]}**：${mj[2]!.trim()}`)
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

function matchCodeDashLine(trimmed: string): { head: string; desc: string } | null {
  const simple = trimmed.match(CODE_DASH_LINE)
  if (simple) return { head: simple[1]!, desc: simple[2]!.trim() }
  if (!CODE_META_DASH_LINE.test(trimmed)) return null
  CODE_META_DASH_LINE.lastIndex = 0
  const full = trimmed.match(
    new RegExp(`^(\`[^\`]+\`\\s*[（(][^）)\\n]+[）)])\\s*${CODE_SEP}\\s*(.+)$`),
  )
  if (full) return { head: full[1]!.trim(), desc: full[2]!.trim() }
  return null
}

/** 连续「`code` — 描述」行提升为 GFM 列表，避免被 Markdown 并成一段 */
export function promoteCodeDashLinesToList(text: string): string {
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

/** 把同一行里挤在一起的多个 `code` — 描述 拆成多行列表 */
export function expandInlineCodeDashToList(text: string): string {
  return text
    .split('\n')
    .map((line) => expandInlineCodeDashOnLine(line))
    .join('\n')
}

function expandInlineCodeDashOnLine(line: string): string {
  if (line.trimStart().startsWith('- ') || line.trimStart().startsWith('* ')) return line
  const matches: { index: number; len: number }[] = []
  const re = new RegExp(INLINE_CODE_DASH_START.source, 'g')
  let m: RegExpExecArray | null
  while ((m = re.exec(line)) !== null) {
    matches.push({ index: m.index, len: m[0].length })
  }
  if (matches.length < 2) {
    // 回退：多个 `code` 被中文逗号串在同一行（无统一破折号格式时）
    return expandCommaSeparatedCodes(line)
  }

  const prefix = line
    .slice(0, matches[0]!.index)
    .trimEnd()
    .replace(/[：:]\s*$/, '')
  const items: string[] = []
  const sepTail = new RegExp(`\\s*${CODE_SEP}\\s*$`)
  for (let i = 0; i < matches.length; i++) {
    const cur = matches[i]!
    const head = line
      .slice(cur.index, cur.index + cur.len)
      .replace(sepTail, '')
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

/** `a` 描述，`b` 描述 — 至少 3 个反引号片段时按中文逗号切开 */
function expandCommaSeparatedCodes(line: string): string {
  const tickCount = (line.match(/`[^`]+`/g) ?? []).length
  if (tickCount < 3 || !/[，,]/.test(line)) return line
  if (!/`[^`]+`/.test(line)) return line

  const parts = line.split(/(?<=[^\s])[，,]\s*(?=`)/)
  if (parts.length < 2) return line

  const firstTick = parts[0]!.search(/`/)
  if (firstTick < 0) return line
  const prefix = parts[0]!
    .slice(0, firstTick)
    .trimEnd()
    .replace(/[：:]\s*$/, '')
  const chunks = [parts[0]!.slice(firstTick), ...parts.slice(1)]
  const items = chunks
    .map((c) => c.trim().replace(/[。；;]\s*$/, ''))
    .filter(Boolean)
    .map((c) => {
      const m = c.match(
        new RegExp(
          `^(\`[^\`]+\`(?:\\s*/\\s*\`[^\`]+\`)*(?:\\s*[（(][^）)]+[）)])?)\\s*${CODE_SEP}?\\s*(.*)$`,
        ),
      )
      if (!m) return `- ${c}`
      const head = m[1]!
      const desc = (m[2] ?? '').trim()
      return desc ? `- ${head} — ${desc}` : `- ${head}`
    })
  if (items.length < 2) return line
  return (prefix ? `${prefix}\n\n` : '') + items.join('\n')
}

/**
 * 把行尾/段末粘连的引导语（请问、有什么…）撕到下一段。
 * 行内空白用 [ \t\u3000]；避免 \s 跨行误伤版式。
 */
export function peelTrailingCta(text: string): string {
  let s = text
  const sp = '[ \\t\\u3000]*'

  s = s.replace(new RegExp(`([^\\s\\n])${sp}(请问)\\s*$`, 'gm'), '$1\n\n$2')
  s = s.replace(new RegExp(`([^\\s\\n])${sp}(请问)(?=有什么|您|我可以)`, 'g'), '$1\n\n$2')
  s = s.replace(
    new RegExp(
      `([\\u4e00-\\u9fffA-Za-z0-9）).！？])${sp}(有什么(?:我|您|可以)|您(?:需要|想要?)|无论是)`,
      'g',
    ),
    '$1\n\n$2',
  )
  s = s.replace(new RegExp(`([？?！!。])${sp}(无论是|随时告诉)`, 'g'), '$1\n\n$2')
  s = s.replace(/\n\n请问\n+(有什么)/g, '\n\n请问$1')

  return s
}

/** 常见小节标题（有无加粗均可） */
const SECTION_HEAD =
  '(?:验证结果|体验细节|如何运行|功能(?:特性|列表)?|使用(?:方法|说明)|安装(?:步骤)?|注意事项|运行(?:方式|说明)|测试结果|总结|下一步|候选(?:数)?)'

/**
 * 行内粘连的小节标题撕成独立段。
 * 不主动加粗；段间保留一个空行，标题与列表之间不额外空行。
 */
export function splitGluedSectionHeadings(text: string): string {
  let s = text
  // 带冒号加粗：**如何运行：**
  s = s.replace(/([^\n*])(\*\*[\u4e00-\u9fff][\u4e00-\u9fffA-Za-z0-9]{0,14}[：:]\*\*)/g, '$1\n\n$2')
  // 无冒号加粗常见词：**验证结果**
  s = s.replace(new RegExp(`([^\\n*])(\\*\\*(?:${SECTION_HEAD})\\*\\*)`, 'g'), '$1\n\n$2')
  // 无加粗：均正常如何运行：
  s = s.replace(new RegExp(`([^\\n*])((?:${SECTION_HEAD})[：:])`, 'g'), '$1\n\n$2')
  // 无加粗带括号说明：验证结果（…）：
  s = s.replace(/([^\n])((?:验证结果|体验细节|如何运行)[（(][^）)\n]{0,48}[）)][：:])/g, '$1\n\n$2')
  return s
}

/**
 * 把「标题：-A-B-C」或列表行内粘连的 -下一项 拆成真列表。
 * 只切开无空格的 `-`（避免误伤 `python3 -m`）；引号/反引号内不切。
 */
export function expandGluedDashLists(text: string): string {
  return text
    .split('\n')
    .flatMap((line) => expandGluedDashListOnLine(line))
    .join('\n')
}

function expandGluedDashListOnLine(line: string): string[] {
  const listPrefix = line.match(/^(\s*[-*]\s+)/)
  if (listPrefix) {
    const body = line.slice(listPrefix[1]!.length)
    const items = splitDashListItems(body)
    if (items.length < 2) return [line]
    return items.map((it, i) => (i === 0 ? `${listPrefix[1]}${it.trim()}` : `- ${it.trim()}`))
  }

  const m = line.match(/^(.*?.[：:])\s*-([\u4e00-\u9fffA-Za-z「`].*)$/)
  if (!m) return [line]
  const prefix = m[1]!
  // 避免 URL 冒号误伤（极少见整行形态）
  if (/https?:\/\/\S*[：:]\s*-/i.test(line)) return [line]
  const items = splitDashListItems(m[2]!)
  if (items.length === 0) return [line]
  if (items.length === 1) return [`${prefix}`, `- ${items[0]!.trim()}`]
  return [`${prefix}`, ...items.map((it) => `- ${it.trim()}`)]
}

function splitDashListItems(rest: string): string[] {
  const items: string[] = []
  let buf = ''
  let quoteDepth = 0
  let inCode = false
  for (let i = 0; i < rest.length; i++) {
    const c = rest[i]!
    if (c === '`') {
      inCode = !inCode
      buf += c
      continue
    }
    if (!inCode && (c === '「' || c === '『')) {
      quoteDepth += 1
      buf += c
      continue
    }
    if (!inCode && (c === '」' || c === '』') && quoteDepth > 0) {
      quoteDepth -= 1
      buf += c
      continue
    }
    if (!inCode && quoteDepth === 0 && c === '-') {
      const prev = buf[buf.length - 1]
      const next = rest[i + 1]
      // 无空格粘连、下一项以中文开头、当前项足够长
      if (
        prev &&
        next &&
        !/\s/.test(prev) &&
        /[\u4e00-\u9fff]/.test(next) &&
        buf.trim().length >= 6
      ) {
        items.push(buf)
        buf = ''
        continue
      }
    }
    buf += c
  }
  if (buf) items.push(buf)
  return items
}

/**
 * 行内粘连的第二个「标签：」只认常用标签词。
 * 正文里同样会出现「短词 + 冒号」（`结论：我上次判断有误：…`），按长度
 * 分不出来，只按词表拆才不会把一句话撕成两段。
 */
const INLINE_LABEL =
  '(?:结论|总结|原因|说明|注意|问题|方案|建议|状态|结果|背景|目标|计划|风险|影响|验证|依据|证据|改动|变更|限制|前提|做法|步骤|方法|内容|优点|缺点|要点|细节|补充|下一步|后续|待办)'

/** 修复模型把列表/段落挤在同一行（如 `能力：- A- B`） */
export function fixInlineMarkdownLayout(text: string): string {
  let s = text

  // 修复已被拆开的状态符（❌✓ 等不应分段；⚠ 不含 VS16，避免字符类组合歧义）
  s = s.replace(/([❌✓✔✅⚠]|⚠️)\n\n+(?=[「」]?[\u4e00-\u9fffA-Za-z0-9])/gu, '$1 ')
  s = s.replace(/([「『](?:[❌✓✔✅⚠]|⚠️)?)\n\n+(?=[\u4e00-\u9fffA-Za-z0-9])/gu, '$1')

  // 仅问候类表情后接正文 → 分段（绝不碰 ❌ 等状态符）
  s = s.replace(/([😊😄😃😀🙂😉🤗🎉✨👍🤣😆])([\u4e00-\u9fffA-Za-z])/gu, '$1\n\n$2')
  // 句末后紧贴 emoji → 空格分隔
  s = s.replace(/([。！？.!?)])([\u{1F300}-\u{1FAFF}\u2600-\u27BF])/gu, '$1 $2')

  // 句末标点后接自我介绍 / 能力段
  s = s.replace(/([。！？])(我(?:具备|可以|能够|会|能|是))/g, '$1\n\n$2')
  s = s.replace(/([。！？])((?:以下)?(?:多种)?能力)/g, '$1\n\n$2')

  // 「比如/如下/例如：」后强制空行（不含「包括」，避免误伤正文）
  s = s.replace(/(比如|如下|例如)([：:])[ \t]*/g, '$1$2\n\n')

  // 正文后紧贴小节标题 → 新段（不加粗）
  s = splitGluedSectionHeadings(s)

  // 冒号 / 加粗标题后紧贴「-正文」→ 列表（标题与列表间不留空行）
  // 仅当 - 后是中文/加粗/反引号，避免「已通过：- git diff --check」被拆成列表
  s = s.replace(/([：:])\s*-(?=\s+(?:[\u4e00-\u9fff]|`|\*\*))/g, '$1\n-')
  s = s.replace(/(\*\*[^*\n]+?\*\*)\s*-(?=[\u4e00-\u9fff*`])/g, '$1\n- ')

  // 「标题：-A-B-C」与行内粘连列表项
  s = expandGluedDashLists(s)

  // 列表项粘连下一个加粗标题：…工具-**发起网络请求** → …工具\n- **发起网络请求**
  s = s.replace(/([\u4e00-\u9fffA-Za-z0-9）)])\s*-\s*(\*\*[^*\n]+?\*\*)/g, '$1\n- $2')

  // 行内连续列表项：- 后必须是中文/加粗/反引号。
  // 不能用 A-Za-z，否则「检查；- git diff --check」会被拆行，后文整段变成列表项。
  // 只吃行内空白：已有换行时列表项本来就成行，把空行收掉会让列表贴住上一段
  s = s.replace(/(?<=[\u4e00-\u9fff。！？；;])[ \t\u3000]*-\s+(?=[\u4e00-\u9fff*`])/g, '\n- ')

  // 行内粘连的第二个「标签：」；避开 URL / 反引号片段
  s = s.replace(
    new RegExp(`([：:][^\\n：:]{1,48}?)(${INLINE_LABEL}[：:])`, 'g'),
    (full, g1: string, g2: string) => {
      if (g1.includes('//') || g1.includes('`') || /\/|:\d/.test(g1)) return full
      // 标签词不能从词中间开始（`上次出错原因：` 里 `原因` 前面还有字）
      if (/[\u4e00-\u9fffA-Za-z0-9]/.test(g1[g1.length - 1] ?? '')) return full
      return `${g1.replace(/[ \t\u3000]+$/, '')}\n\n${g2}`
    },
  )

  // 标题与列表之间的多余空行收掉
  s = s.replace(/([：:])\n\n+(?=- )/g, '$1\n')
  s = s.replace(/(\*\*[^*\n]+?\*\*)\n\n+(?=- )/g, '$1\n')

  // 编号列表粘连
  s = s.replace(/(\d+\.\s+[^\n]+?)(?=\d+\.\s+)/g, '$1\n')

  s = peelTrailingCta(s)

  // 中英文/缩写与中文粘连
  s = s.replace(/\bAI([\u4e00-\u9fff])/g, 'AI $1')
  s = s.replace(/\bUTC([\u4e00-\u9fff])/g, 'UTC $1')
  s = s.replace(/\bURL([\u4e00-\u9fff])/g, 'URL $1')
  s = s.replace(/\bnpm([\u4e00-\u9fff])/gi, 'npm $1')
  s = s.replace(/\bMCP([\u4e00-\u9fff])/g, 'MCP $1')
  s = s.replace(/Shell([\u4e00-\u9fff])/g, 'Shell $1')

  // em dash 后紧贴中文时补空格（**—抓取** → **— 抓取）
  s = s.replace(/—([\u4e00-\u9fffA-Za-z])/g, '— $1')
  // 中文 em dash 两侧留空
  s = s.replace(/([\u4e00-\u9fff])—([\u4e00-\u9fff])/g, '$1 — $2')

  // 列表末「等小工具有需要的话」撕成下一段
  s = s.replace(/([^\n])(有需要的话[，,])/g, '$1\n\n$2')
  s = s.replace(/([）).！？])(需要我)/g, '$1\n\n$2')

  s = expandInlineCodeDashToList(s)
  s = promoteColonLinesToList(s)
  s = promoteCodeDashLinesToList(s)
  s = peelTrailingCta(s)

  // promote 可能再度引入标题后空行
  s = s.replace(/([：:])\n\n+(?=- )/g, '$1\n')
  s = s.replace(/(\*\*[^*\n]+?\*\*)\n\n+(?=- )/g, '$1\n')

  return s
}

/** 路径段里的 ASCII 字符（不含分隔符/空白），用于判断转义后面是否真是一个路径段。 */
const PATH_SEGMENT_CHAR = /[A-Za-z0-9_.$@~()+-]/
/** 紧邻 `\` 的路径 token（不含空白），用于识别相对路径段。 */
const PATH_TOKEN_CHAR = /[A-Za-z0-9_.$@~()+\-:\\/]/
/** 更宽的路径上下文（允许空格，`Program Files` / `My Documents`）。 */
const PATH_WIDE_CHAR = /[A-Za-z0-9_.$@~()+\-:\\/ ]/

/**
 * `\` 后跟 n/t/r 时，判断这处反斜杠其实是 Windows 路径分隔符，而不是控制字符转义。
 *
 * 不能只看「token 里有没有盘符」再整段遮蔽：含空格的路径、相对路径都会漏，
 * 贪婪 token 还会把紧随其后的散文一起吞掉。这里逐个转义点判断：
 * - 后面必须跟一个真正的路径段（至少 2 个 ASCII 路径字符），中文散文即停；
 * - 盘符 / UNC 是强证据（覆盖 `C:\Program Files\nodejs` 这类含空格绝对路径）；
 * - 相对路径要求已有反斜杠分隔（`web\src\node_modules`），或本身是 `\t`/`\r`
 *   （`src\test` 不能变成 tab）。
 * 其余情况（`第一行\n第二行`、英文散文 `Use this\ncommand`）照常还原。
 */
function isPathEscape(text: string, backslashIndex: number): boolean {
  const letter = text[backslashIndex + 1]
  if (letter !== 'n' && letter !== 't' && letter !== 'r') return false

  let right = backslashIndex + 2
  while (right < text.length && PATH_SEGMENT_CHAR.test(text[right]!)) right += 1
  // 转义字母自身 + 右侧至少要凑成一个 2 字符的路径段。
  if (right - (backslashIndex + 2) < 1) return false

  let narrowStart = backslashIndex - 1
  while (narrowStart >= 0 && PATH_TOKEN_CHAR.test(text[narrowStart]!)) narrowStart -= 1
  const narrowLeft = text.slice(narrowStart + 1, backslashIndex)
  if (!narrowLeft) return false

  let wideStart = backslashIndex - 1
  while (wideStart >= 0 && PATH_WIDE_CHAR.test(text[wideStart]!)) wideStart -= 1
  const wideWithSep = text.slice(wideStart + 1, backslashIndex + 1)

  if (/(?:^|[^A-Za-z0-9])[A-Za-z]:[\\/]/.test(wideWithSep)) return true
  if (wideWithSep.startsWith('\\\\')) return true
  // `\t` `\r` 作为「制表/回车」转义极少出现在正文，相对路径下也一律保护。
  if (letter === 't' || letter === 'r') return true
  // `\n` 在相对路径里只有当左边已有反斜杠分隔时才保护（`web\src\node_modules`）。
  return narrowLeft.includes('\\')
}

/**
 * 还原模型输出里的字面量转义（`\n` `\t` `\r`），但保留 Windows 路径分隔符。
 * 无保护的全局替换会把 `D:\repo` 改写成 `D:epo`、把 `D:\node_modules` 拆成两行。
 */
export function unescapeLiteralControlChars(text: string): string {
  let out = ''
  for (let i = 0; i < text.length; i += 1) {
    const char = text[i]!
    if (char === '\\' && i + 1 < text.length) {
      const next = text[i + 1]
      if ((next === 'n' || next === 't' || next === 'r') && isPathEscape(text, i)) {
        out += char + next
        i += 1
        continue
      }
      if (next === 'n') {
        out += '\n'
        i += 1
        continue
      }
      if (next === 't') {
        out += '\t'
        i += 1
        continue
      }
      if (next === 'r') {
        i += 1
        continue
      }
    }
    out += char
  }
  return out.replace(/\r\n/g, '\n')
}

export function normalizeAssistantMarkdown(text: string): string {
  let s = stripToolJsonArtifacts(text)
  // 去掉零宽字符，避免打断 `code` — 描述 匹配
  s = s.replace(/\u200b|\u200c|\u200d|\ufeff/g, '')
  s = unescapeLiteralControlChars(s)
  s = fixInlineMarkdownLayout(s)
  s = repairOverMatchedInlineCode(s)
  s = s.replace(/\n{3,}/g, '\n\n')
  return s.trimEnd()
}

/**
 * 抑制「格式过度匹配」：
 * - 未闭合的孤立 `
 * - 把大段中文散文吞进行内 code 的配对 `
 * 保留短标识符、路径、URL、shell 命令等合理行内代码。
 */
export function repairOverMatchedInlineCode(text: string): string {
  const chunks = splitByFenceBlocks(text)
  return chunks.map((c) => (c.fence ? c.text : repairInlineCodeInProse(c.text))).join('')
}

function splitByFenceBlocks(text: string): { text: string; fence: boolean }[] {
  const out: { text: string; fence: boolean }[] = []
  const re = /```[\s\S]*?(?:```|$)/g
  let last = 0
  let m: RegExpExecArray | null
  while ((m = re.exec(text)) !== null) {
    if (m.index > last) out.push({ text: text.slice(last, m.index), fence: false })
    out.push({ text: m[0], fence: true })
    last = m.index + m[0].length
  }
  if (last < text.length) out.push({ text: text.slice(last), fence: false })
  return out.length ? out : [{ text, fence: false }]
}

function repairInlineCodeInProse(text: string): string {
  let out = ''
  let i = 0
  while (i < text.length) {
    if (text[i] !== '`') {
      out += text[i]
      i += 1
      continue
    }
    // 跳过已是 fence 的情况（split 已隔离）；连续 ``` 少见，保守跳过
    if (text.startsWith('```', i)) {
      out += '```'
      i += 3
      continue
    }
    const close = text.indexOf('`', i + 1)
    if (close < 0) {
      // 孤立开引号：丢弃，避免后续正文被吃进 code
      i += 1
      continue
    }
    const inner = text.slice(i + 1, close)
    if (shouldUnwrapInlineCode(inner)) {
      // 只丢掉开引号，关闭侧的 ` 可能是下一个合法 code 的开头
      i += 1
      continue
    }
    out += `\`${inner}\``
    i = close + 1
  }
  return out
}

function shouldUnwrapInlineCode(inner: string): boolean {
  if (!inner.trim()) return true
  if (inner.includes('\n')) return true
  const cjk = (inner.match(/[\u4e00-\u9fff]/g) ?? []).length
  // 含较多汉字 = 散文被误包进 code
  if (cjk >= 6) return true
  if (cjk >= 2 && /[，。！？；、：:]/.test(inner)) return true
  // URL / 路径 / 命令保留
  const t = inner.trim()
  if (/^https?:\/\//i.test(t)) return false
  if (/^[./~][\w./:@%+=_-]+$/.test(t)) return false
  if (/^[\w.-]+\.[a-z]{2,8}([/?#].*)?$/i.test(t)) return false
  if (/^[a-z][\w-]*(\s+-+[\w.-]+|\s+[\w./${}*=|"'-]+)+$/i.test(t) && t.length <= 160) {
    return false
  }
  // 超长且不像命令的片段
  if (t.length > 100 && cjk > 0) return true
  return false
}
