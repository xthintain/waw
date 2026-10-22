import type { AtRefToken, SlashInvocation, SlashPrefix } from './types'

/** 解析整行是否为 `/cmd args` 或 `$cmd args`（行首） */
export function parseInvocation(line: string): SlashInvocation | null {
  const trimmed = line.trim()
  if (!trimmed) return null
  const prefix = trimmed[0]
  if (prefix !== '/' && prefix !== '$') return null
  const rest = trimmed.slice(1)
  const space = rest.search(/\s/)
  const command = (space === -1 ? rest : rest.slice(0, space)).toLowerCase()
  if (!command) return null
  const args = space === -1 ? '' : rest.slice(space + 1).trim()
  return { prefix: prefix as SlashPrefix, command, args, raw: trimmed }
}

/** 光标处激活的触发器（补全用） */
export interface ActiveTrigger {
  prefix: '/' | '$' | '@'
  start: number
  query: string
}

export function detectActiveTrigger(text: string, cursor: number): ActiveTrigger | null {
  const before = text.slice(0, cursor)
  // @ 引用：从光标向左找 @，前字符不能是字母数字_
  const atMatch = /(?:^|[\s(,])@([^\s,;]*)$/.exec(before)
  if (atMatch) {
    const query = atMatch[1] ?? ''
    const start = before.length - query.length - 1
    return { prefix: '@', start, query }
  }

  // 行首或空白后的 / $ 命令
  const cmdMatch = /(?:^|\s)([/$])([^\s]*)$/.exec(before)
  if (cmdMatch) {
    const prefix = cmdMatch[1] as '/' | '$'
    const query = cmdMatch[2] ?? ''
    const start = before.length - query.length - 1
    return { prefix, start, query }
  }

  return null
}

/** 扫描消息内所有 @path 令牌 */
export function scanAtRefs(text: string): AtRefToken[] {
  const out: AtRefToken[] = []
  const re = /(?:^|[\s(,])@([^\s,;]+)/g
  let m: RegExpExecArray | null
  while ((m = re.exec(text)) !== null) {
    const path = m[1] ?? ''
    const atIndex = m.index + m[0].length - path.length - 1
    out.push({
      start: atIndex,
      end: atIndex + path.length + 1,
      query: path,
      path,
    })
  }
  return out
}

export function replaceRange(
  text: string,
  start: number,
  end: number,
  insert: string,
): {
  text: string
  cursor: number
} {
  const next = text.slice(0, start) + insert + text.slice(end)
  return { text: next, cursor: start + insert.length }
}
