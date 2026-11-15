// 输入框提交载荷：chat 与工程树两个 composer 共用，hook 也只依赖这里，
// 不去 import 组件（P5 解环）。

export interface ChatSubmitPayload {
  /** 发给 LLM 的展开后文本 */
  prompt: string
  /** 输入框原始文本（UI 展示用） */
  displayText: string
  slashMeta?: Record<string, unknown>
  /** /goal 设定：与 run 同发，由 agent-service 写入会话 goal */
  goalObjective?: string
}
