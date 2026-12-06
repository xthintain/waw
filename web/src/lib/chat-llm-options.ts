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

/**
 * 打开聊天/刷新模型目录时选中哪个模型。
 *
 * 顺序有意如此：**会话自己的绑定优先**。Hub 的 `activeModelId` 是一个全局指针，
 * 任何会话（甚至另一个窗口/用户）点选模型都会改它；如果刷新目录时优先用它，
 * 就会把本会话已绑定的模型覆盖成最后的全局选择，接着 run 消息又把这个错误模型
 * 发给服务端（服务端以客户端 modelId 为准），于是「明明选了 A，请求却落到 B」。
 *
 * 仅在没有会话绑定时才跟随全局 active，再退回本地缓存/第一个可用模型。
 */
export function pickInitialChatModel(input: {
  modelIds: readonly string[]
  activeModelId: string | null | undefined
  sessionModelId?: string | null
  storedModelId?: string | null
}): string {
  const known = (id: string | null | undefined): id is string =>
    Boolean(id && input.modelIds.includes(id))
  if (known(input.sessionModelId)) return input.sessionModelId
  if (known(input.activeModelId)) return input.activeModelId
  if (known(input.storedModelId)) return input.storedModelId
  return input.modelIds[0] ?? ''
}
