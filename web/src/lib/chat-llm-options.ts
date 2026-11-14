// 聊天输入区的模型/推理选项：类型与纯取值工具。
//
// 放 lib 而非组件：store/hook 也要用这些形状，组件目录只应有渲染。
import type {
  LlmModelEntry,
  LlmProviderEntry,
  LlmProviderPresetDto,
  LlmReasoningEffort,
} from '@waw/shared-types'

export const REASONING_OPTIONS: { value: LlmReasoningEffort; label: string }[] = [
  { value: 'off', label: 'off' },
  { value: 'low', label: 'low' },
  { value: 'medium', label: 'medium' },
  { value: 'high', label: 'high' },
  { value: 'xhigh', label: 'xhigh' },
  { value: 'max', label: 'max' },
]

/** 模型声明的推理强度子集；没声明就给全部档位。 */
export function reasoningOptionsForModel(
  supported?: LlmReasoningEffort[],
): { value: LlmReasoningEffort; label: string }[] {
  if (!supported?.length) return REASONING_OPTIONS
  return REASONING_OPTIONS.filter((o) => supported.includes(o.value))
}

export interface ChatModelOption {
  model: LlmModelEntry
  provider: LlmProviderEntry
  preset?: LlmProviderPresetDto
}
