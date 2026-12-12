/**
 * What the strip above the composer says while the model is thinking.
 *
 * The strip used to print the step's raw machine label (`thinking`), which read
 * like an internal state leaking into the UI and stayed on screen for the whole
 * think. These lines keep the same meaning but sound like a person; they are
 * short enough to share the row with the step counter and the run clock, and a
 * long think rotates through them instead of freezing on one line.
 */

export const THINKING_PHRASES = [
  '神魂正在魂游天外',
  '等待命令执行',
  '神经元正在开会',
  '正在和上下文搏斗',
  '灵感正在路上',
  '正在把念头排成队',
  '正在翻记忆抽屉',
  '脑子里正在跑马',
  '正在酝酿馊主意',
  '正在把思路拧成绳',
  '正在推演下一步',
  '思绪正在加载',
  '正在掂量算力',
  '正在替你多想一步',
  '齿轮转得冒烟',
  '正在假装很冷静',
] as const

/** How long one line stays up before the strip swaps to the next one. */
export const THINKING_PHRASE_ROTATE_MS = 5_000

/**
 * FNV-1a hash of the run's key, so two runs do not open on the same line and
 * a re-render (or a replayed event) never reshuffles the order mid-think.
 */
export function thinkingPhraseSeed(key: string): number {
  let hash = 0x811c9dc5
  for (let i = 0; i < key.length; i += 1) {
    hash ^= key.charCodeAt(i)
    hash = Math.imul(hash, 0x01000193)
  }
  return hash >>> 0
}

/** Phrase for a tick; negative or huge seeds still land inside the list. */
export function thinkingPhrase(seed: number): string {
  const n = THINKING_PHRASES.length
  const i = ((Math.trunc(seed) % n) + n) % n
  return THINKING_PHRASES[i]!
}
