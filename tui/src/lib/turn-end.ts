/** 整个 agent run 的结束契约：任一模型输出通道出现后立即 done。 */

export const WAW_TURN_END_SIG = 'e7b0c4a19d2f'

/** 权威 JSON。sig 固定，避免与用户正文 JSON 碰撞。 */
export const WAW_TURN_END_JSON = `{"$waw":"turn_end","v":1,"sig":"${WAW_TURN_END_SIG}"}`

/** 兼容短标签；与 JSON 等价。 */
export const WAW_TURN_END_TAG = `<waw:turn_end sig="${WAW_TURN_END_SIG}"/>`

function escapeRe(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

const CONTRACT_RE = new RegExp(
  `(?:^|\\n)[ \\t]*(?:${escapeRe(WAW_TURN_END_JSON)}|${escapeRe(WAW_TURN_END_TAG)})[ \\t]*(?=\\n|$)`,
)

function clipBefore(text: string, idx: number): string {
  return text
    .slice(0, idx)
    .replace(/[ \t]+$/u, '')
    .replace(/\n+$/u, '')
}

export function inspectTurnEnd(text: string): { visible: string; ended: boolean } {
  const m = CONTRACT_RE.exec(text)
  CONTRACT_RE.lastIndex = 0
  if (m) return { visible: clipBefore(text, m.index), ended: true }
  const hits = [text.indexOf(WAW_TURN_END_JSON), text.indexOf(WAW_TURN_END_TAG)].filter(
    (i) => i >= 0,
  )
  if (hits.length === 0) return { visible: text, ended: false }
  return { visible: clipBefore(text, Math.min(...hits)), ended: true }
}

export function stripTurnEndContract(text: string): string {
  return inspectTurnEnd(text).visible
}

export function hasTurnEndContract(text: string): boolean {
  return inspectTurnEnd(text).ended
}
