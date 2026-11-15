/**
 * 工具卡的「执行」块要显示的文本。
 *
 * 宿主只给一行 note（命令 / 路径 / 查询，≤120 字），它本身是纯文本；但插件与
 * 远端工具也可能把一段 JSON 塞进 note。这里把 JSON 形态按两空格美化，其余
 * 原样返回——解析失败、原始值或超大文本都不改动，绝不抛异常。
 */
const MAX_PRETTY_CHARS = 12_288

export function formatToolArgs(args: string): string {
  const text = args.trim()
  if (!text || text.length > MAX_PRETTY_CHARS) return text
  if (!text.startsWith('{') && !text.startsWith('[')) return text
  try {
    const value: unknown = JSON.parse(text)
    if (typeof value !== 'object' || value === null) return text
    return JSON.stringify(value, null, 2)
  } catch {
    return text
  }
}
