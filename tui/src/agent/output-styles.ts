/**
 * The prompt prose for each reply layout.
 *
 * A layout is a contract the MODEL follows while writing — structure, tone,
 * length, which decorations are allowed — not a post-processing pass over its
 * text. Rewriting finished Markdown locally has to guess what is prose and what
 * is a code block, a path or a log line; telling the model up front does not.
 *
 * `concise` is the default and the closest to the pre-existing single layout.
 * `professional` is the archivable report shape, `cute` the light conversational
 * one. All three still obey the shared rules in `system-prompt.ts` (conclusion
 * first, the three-part closing note, tool discipline).
 */
import { OUTPUT_STYLE_IDS, type OutputStyleId } from '../config/output-style.js'

export interface OutputStyle {
  label: string
  /** One line, used in the catalogue of the styles that are not current. */
  summary: string
  /** What the model does differently when this style is current. */
  rules: string[]
}

export const OUTPUT_STYLES: Record<OutputStyleId, OutputStyle> = {
  concise: {
    label: '简洁',
    summary: '结论先行、能一句不两句；日常回答与单点改动。',
    rules: [
      '第一行给结论；不写“好的 / 我来 / 先说背景”。',
      '通常不分节；用「标签：值」或 3–5 条短列表承载依据与动作。',
      '总长尽量控制在 15 行内（代码本身更长时除外）；风险与未验证项仍要写。',
    ],
  },
  professional: {
    label: '专业',
    summary: '结论、依据、做法、风险分层；汇报、评审与交接。',
    rules: [
      '固定顺序：结论 → 依据/影响 → 做法 → 风险与未验证。',
      '用 `##` 分节（最多 3 个）；结论必须带证据：`file:line`、命令、指标或日志原文。',
      '失败、假设与边界条件单独列出；不要把未验证写成通过。',
      '语气中性、可归档，不用口语、感叹号和表情。',
    ],
  },
  cute: {
    label: '可爱',
    summary: '温和短句、少量语气词与表情；轻松的日常对话。',
    rules: [
      '开头一句温和应答（不超过一行），然后给要点。',
      '不用 `##`；用 `**加粗**` 短标签或 2–4 条短列表，句子短。',
      '每节最多一个表情，不堆叠、不用表情替代信息；代码、路径、命令保持原样。',
      '允许“呀/啦/哦”等语气词，但不影响信息密度；错误也照实说。',
    ],
  },
}

const SHARED_RULES = [
  '版式只作用于最终总结；工具调用之间不写正文，因此不存在「过程中的第一行」。',
  '版式只管语气与篇幅；证据、三要素总结与工具纪律不因版式改变。',
  '不用 emoji 做装饰，除非当前版式允许（可爱：每节最多一个）。',
  '用户本轮明确点名版式（如“用专业版式”“可爱一点”）时以用户为准；否则用当前版式。一次回答只用一个版式，不要混搭。',
]

/** The system-prompt section: the current style plus a catalogue of the others. */
export function outputStyleSection(active: OutputStyleId): string {
  const current = OUTPUT_STYLES[active]
  const others = OUTPUT_STYLE_IDS.filter((id) => id !== active)
  return [
    `## 正文版式（当前：${current.label}）`,
    ...SHARED_RULES.map((rule) => `- ${rule}`),
    ...current.rules.map((rule) => `- ${rule}`),
    '- 其他版式（用户点名时可切换）：',
    ...others.map((id) => `  ${OUTPUT_STYLES[id].label}：${OUTPUT_STYLES[id].summary}`),
  ].join('\n')
}
