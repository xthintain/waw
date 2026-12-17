/** 日志脱敏：只保留 URL 路径，剥离查询串与哈希（WS 升级 URL 携 access token）。 */
export function redactUrlPath(rawUrl: string | undefined): string {
  if (!rawUrl) return ''
  let end = rawUrl.length
  const query = rawUrl.indexOf('?')
  if (query !== -1 && query < end) end = query
  const hash = rawUrl.indexOf('#')
  if (hash !== -1 && hash < end) end = hash
  return rawUrl.slice(0, end) || '/'
}
