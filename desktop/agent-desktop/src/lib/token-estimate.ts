/**
 * Character-based token estimates for the context and speed meters.
 *
 * Latin text costs roughly four characters per token; Japanese/Chinese/Korean
 * text costs roughly ONE token per character. Dividing everything by four made
 * a Chinese prompt look four times smaller than the request really was — and
 * the same error made tok/s read four times too low. These estimates mirror the
 * TUI's (`tui/src/agent/context.ts`); a provider-reported count replaces them
 * whenever the endpoint sends usage.
 */
const CJK_RANGES = new RegExp(
  '[\\u3000-\\u303f\\u3040-\\u30ff\\u3400-\\u4dbf\\u4e00-\\u9fff\\uf900-\\ufaff\\uac00-\\ud7af\\uff00-\\uffef]',
  'g',
)

export function estimateTokens(text: string): number {
  if (!text) return 0
  const cjk = text.match(CJK_RANGES)?.length ?? 0
  return Math.ceil(cjk + (text.length - cjk) / 4)
}

/** For call sites that only track a character count (legacy events, images). */
export function tokensForChars(chars: number): number {
  if (chars <= 0) return 0
  return Math.ceil(chars / 4)
}
