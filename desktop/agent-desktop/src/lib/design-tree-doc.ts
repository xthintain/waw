/**
 * 把节点的 `tag` 读成一份分层的设计文档。
 *
 * `tag` 一直是「该节点的详细计划」的原文，模型按方法书写成：
 *
 *   ## 概述
 *   一句话说明交付什么。
 *   ## 机制
 *   - HITL 用户审阅阻塞：命中审批规则时 run 停在 pendingHitl……
 *   ## 策略
 *   - 只拦危险操作：……
 *
 * 这里只做展示层的解析，不写回；编辑时用 `serializeDesignDoc` 生成同一种
 * 文本再交给宿主。旧树里的自由文本不会被丢掉——没有小标题时整段落在
 * 「设计」一节里。
 *
 * 纯函数：层级怎么切、标题怎么拆，是截图看不出、却最容易出错的部分。
 */

export interface DesignDocItem {
  /** 一条可点名的设计决定；旧文本可能没有小标题。 */
  title?: string
  body: string
}

export interface DesignDocSection {
  title: string
  items: DesignDocItem[]
}

/** 不写 `##`、单独成行的已知层级名。 */
const KNOWN_SECTIONS = new Set([
  '概述',
  '机制',
  '策略',
  '架构',
  '边界',
  '验收',
  '目标',
  '依赖',
  '设计',
  '做什么',
  '不做什么',
])

interface Heading {
  /** 1 = 一节，2 = 一条小标题。 */
  level: 1 | 2
  text: string
}

function cleanBold(text: string): string {
  return text.replace(/^\*\*(.+?)\*\*$/, '$1').trim()
}

/** `- 名称：说明` / `- 名称 | 说明` / `- 纯文本`。 */
function splitItem(text: string): DesignDocItem {
  const value = cleanBold(text.trim())
  const split = value.match(/^([^：:|]{1,40})\s*[：:|]\s*(.+)$/)
  if (split && split[2].trim()) {
    return { title: split[1].trim(), body: split[2].trim() }
  }
  return { body: value }
}

function headingOf(line: string): Heading | null {
  const hashed = line.match(/^(#{1,4})\s+(.+)$/)
  if (hashed) {
    return { level: hashed[1].length === 3 ? 2 : 1, text: hashed[2].trim() }
  }
  const bare = line.replace(/[：:]$/, '').trim()
  if (line.length <= 8 && KNOWN_SECTIONS.has(bare)) return { level: 1, text: bare }
  return null
}

export function parseDesignDoc(tag: string): DesignDocSection[] {
  const sections: DesignDocSection[] = []
  let section: DesignDocSection | null = null
  let item: DesignDocItem | null = null

  const ensureSection = (): DesignDocSection => {
    if (!section) {
      section = { title: '设计', items: [] }
      sections.push(section)
    }
    return section
  }

  for (const raw of tag.replace(/\r\n?/g, '\n').split('\n')) {
    const line = raw.trim()
    if (!line) {
      item = null
      continue
    }

    const heading = headingOf(line)
    if (heading?.level === 2) {
      item = { title: heading.text, body: '' }
      ensureSection().items.push(item)
      continue
    }
    if (heading?.level === 1) {
      section = { title: heading.text, items: [] }
      sections.push(section)
      item = null
      continue
    }

    const bullet = line.match(/^[-*•]\s+(.*)$/)
    if (bullet) {
      item = splitItem(bullet[1])
      ensureSection().items.push(item)
      continue
    }

    if (item) {
      item.body = item.body ? `${item.body}\n${line}` : line
    } else {
      item = { body: line }
      ensureSection().items.push(item)
    }
  }

  return sections.filter((entry) => entry.items.length > 0)
}

/** Canonical text for the editor; parsing it again yields the same sections. */
export function serializeDesignDoc(sections: DesignDocSection[]): string {
  return sections
    .map((section) => {
      const items = section.items.map((item) => {
        const first = item.title
          ? item.body
            ? `${item.title}：${item.body}`
            : item.title
          : item.body
        return `- ${first.split('\n').join('\n  ')}`
      })
      return [`## ${section.title}`, ...items].join('\n')
    })
    .join('\n\n')
}

/** What the editor should start from: canonical when structured, raw otherwise. */
export function designDocForEdit(tag: string): string {
  const sections = parseDesignDoc(tag)
  const trimmed = tag.trim()
  // Free-form prose parses into one untitled 「设计」 item that is the whole
  // text. Editing should show exactly what the model wrote, not wrap it in a
  // heading the user never agreed to.
  const freeForm =
    sections.length === 1 &&
    sections[0].title === '设计' &&
    sections[0].items.length === 1 &&
    !sections[0].items[0].title &&
    sections[0].items[0].body === trimmed
  return freeForm ? trimmed : serializeDesignDoc(sections)
}
