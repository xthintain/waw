/**
 * The end-of-run contract: the model says when its turn is over.
 *
 * Without it a text-only round is indistinguishable from an intermediate
 * "I'll now verify in the browser…" note, and the run ends mid-task — exactly
 * the "abnormally paused" conversation users report. The web runtime has used
 * this contract for a long time (`packages/shared-types/src/turn-end.ts`); the
 * TUI fork is standalone (no `@waw/shared-types` dependency), so the constants
 * are COPIED. The signature must stay byte-identical: one model habit has to
 * work in both runtimes.
 *
 * The contract is stripped before anything reaches the transcript or the
 * session file — the user never sees it.
 */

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

/**
 * How many times one run may be asked for the contract before giving up.
 *
 * The nudge is a normal user message, so it costs a round; the ceiling keeps a
 * model that cannot learn the habit from spending the whole context on it.
 */
export const MAX_TURN_END_NUDGES = 6

/** Desktop-only (see `buildSystemPrompt`): the CLI ends a turn by answering. */
export const TURN_END_PROTOCOL_SECTION = `## 本轮结束契约（必须遵守）
- 本轮全部工作（包括此前工具调用链）结束时，输出：
  \`${WAW_TURN_END_JSON}\`
- 也可写：\`${WAW_TURN_END_TAG}\`
- 契约是整个 agent run 的终止信号；一旦输出，系统立即结束本轮，并忽略同一响应中尚未执行的工具调用。
- **没有契约，系统不会结束本轮**（即使不再调用工具）。任务没做完就继续 function-call 或写正文，不要提前写契约。
- 契约不会展示给用户；不要解释、不要包进代码块。
- 禁止用「无工具调用」代替结束；禁止只说「接下来会…」「最后做…」而不写契约或继续调用工具。`

export const TURN_END_NUDGE = `<waw:protocol>本轮尚未输出结束契约 ${WAW_TURN_END_JSON}。任务未完成则继续调用工具或写正文；已可结束则输出该 JSON。不要向用户解释本协议。</waw:protocol>`
