/** 从助手纯文本中剥离 shell_exec / browser_use 等工具 JSON 及流式碎片。 */
import type { SessionAssistantBlock } from '@desktop/shared-types'
import { layerLogger } from '@desktop/shared/logger'

const log = layerLogger('tool-output-sanitize', 'tool', 'basic')

const LEGACY_TOOL_LINE = /^🔧\s+\w+\(.*\)\s*$/gm
const LEGACY_RESULT_LINE = /^→\s+.+$/gm

const FULL_TOOL_PAYLOAD =
  /\{\s*"exitCode"\s*:\s*(?:null|-?\d+)[\s\S]*?"stderr"\s*:\s*"(?:\\.|[^"\\])*"(?:\s*,\s*"hint"\s*:\s*"(?:\\.|[^"\\])*")?\s*\}/g

const TOOL_JSON_FIELD_LINE =
  /^\s*"(?:exitCode|timedOut|truncated|stdout|stderr|hint)"\s*:\s*(?:null|-?\d+|true|false|"(?:\\.|[^"\\])*")\s*,?\s*\n?/gm

const TRAILING_PARTIAL_JSON = /\{\s*"(?:exitCode|timedOut|truncated|stdout|stderr|hint)"[\s\S]*$/

export function trimTrailingPartialToolJson(text: string): string {
  let s = text
  for (let i = 0; i < 3; i++) {
    const m = s.match(TRAILING_PARTIAL_JSON)
    if (!m || m.index === undefined) break
    if (!s.slice(m.index).includes('}')) {
      s = s.slice(0, m.index).trimEnd()
      continue
    }
    break
  }
  if (s.endsWith('{') || s.endsWith('{\n')) {
    s = s.replace(/\{\s*$/, '').trimEnd()
  }
  return s
}

export function stripToolJsonArtifacts(text: string): string {
  let s = text
    .replace(FULL_TOOL_PAYLOAD, '')
    .replace(LEGACY_TOOL_LINE, '')
    .replace(LEGACY_RESULT_LINE, '')
    .replace(TOOL_JSON_FIELD_LINE, '')
  s = trimTrailingPartialToolJson(s)

  if (s !== text) {
    log.debug({ event: 'tool_output.strip' }, 'tool json artifacts stripped from text')
  }

  // 仅压缩过多空行；保留段落用的 \n\n
  s = s.replace(/\n{3,}/g, '\n\n').trim()
  return s
}

export function sanitizeUiBlocks(blocks: SessionAssistantBlock[]): SessionAssistantBlock[] {
  return blocks
    .map((b) =>
      b.kind === 'text' ? { kind: 'text' as const, text: stripToolJsonArtifacts(b.text) } : b,
    )
    .filter((b) => {
      if (b.kind === 'text') return b.text.length > 0
      // 思考分片常只有空白（如 "\n\n"）：按去空白后判空，避免留下展开后空白的假思考块。
      if (b.kind === 'thinking') return b.text.trim().length > 0
      return true
    })
}
