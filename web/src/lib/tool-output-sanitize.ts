/** 从助手纯文本中剥离 shell_exec / browser_use 等工具 JSON 及流式碎片，避免与 ToolExecutionCard 重复渲染。 */

const LEGACY_TOOL_LINE = /^🔧\s+\w+\(.*\)\s*$/gm
const LEGACY_RESULT_LINE = /^→\s+.+$/gm

/** 完整工具 payload（单行或多行 pretty JSON） */
const FULL_TOOL_PAYLOAD =
  /\{\s*"exitCode"\s*:\s*(?:null|-?\d+)[\s\S]*?"stderr"\s*:\s*"(?:\\.|[^"\\])*"(?:\s*,\s*"hint"\s*:\s*"(?:\\.|[^"\\])*")?\s*\}/g

/** 流式输出的 JSON 字段行（含行尾换行） */
const TOOL_JSON_FIELD_LINE =
  /^\s*"(?:exitCode|timedOut|truncated|stdout|stderr|hint)"\s*:\s*(?:null|-?\d+|true|false|"(?:\\.|[^"\\])*")\s*,?\s*\n?/gm

/** 文本末尾未闭合的工具 JSON 前缀 */
const TRAILING_PARTIAL_JSON = /\{\s*"(?:exitCode|timedOut|truncated|stdout|stderr|hint)"[\s\S]*$/

export function trimTrailingPartialToolJson(text: string): string {
  let s = text
  for (let i = 0; i < 3; i++) {
    const m = s.match(TRAILING_PARTIAL_JSON)
    if (!m || !m.index) break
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
  // 仅压缩过多空行；保留段落用的 \n\n（否则 Markdown 版式会塌成一段）
  s = s.replace(/\n{3,}/g, '\n\n').trim()
  return s
}
