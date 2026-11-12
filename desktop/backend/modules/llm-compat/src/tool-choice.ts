import { ensureStrictJsonSchema } from './strict-schema'
import type { LlmMessage, LlmOpenAiTool } from './types'
import { llmUserText } from './user-content'

/** OpenAI / vLLM Chat Completions 的 tool_choice */
export type LlmToolChoice = 'auto' | 'required' | 'none'

/**
 * 本轮是否像「要跑命令 / 调工具」而非闲聊。
 * 命中 → 建议 tool_choice=required（DeepSeek-V3/V4 上比 auto 稳）。
 */
export function looksLikeExecutionTurn(text: string): boolean {
  const t = text.trim()
  if (!t) return false

  if (/^\/(plan|goal|loop|workflow)\b/i.test(t)) return true
  if (/```(?:bash|sh|shell|zsh)\b/i.test(t)) return true

  if (
    /\b(?:shell_exec|run_command|npm |pnpm |yarn |bun |git |docker |kubectl |curl |wget |make |pytest |cargo |systemctl|journalctl)\b/i.test(
      t,
    )
  ) {
    return true
  }

  if (/(?:执行|运行|跑一下|跑下|帮我跑).{0,16}(?:命令|脚本|测试|构建|安装|任务)?/.test(t)) {
    return true
  }
  if (/(?:在终端|用\s*shell|用终端|终端里)/i.test(t)) return true
  if (/(?:读一下|读取|打开|写入|创建|删除|修改).{0,12}(?:文件|目录|配置)/.test(t)) return true
  if (/(?:安装依赖|重新构建|重启服务|查看日志|部署到|部署一下)/.test(t)) return true

  if (
    /\b(?:run|execute|install|deploy|restart)\b.{0,48}\b(?:test|build|command|script|server|service|deps?)?\b/i.test(
      t,
    )
  ) {
    return true
  }

  return false
}

/**
 * 根据对话末尾推断 tool_choice。
 * - 无 tools：不影响（调用方不应设置）
 * - 刚回喂 tool 结果：auto，允许收束成自然语言或继续调工具
 * - 用户本轮像执行类：required
 * - 其余（闲聊等）：auto
 */
export function inferToolChoice(
  messages: LlmMessage[],
  tools?: LlmOpenAiTool[] | null,
): LlmToolChoice {
  if (!tools?.length) return 'auto'
  const last = messages[messages.length - 1]
  if (!last) return 'auto'
  if (last.role === 'tool') return 'auto'
  if (last.role === 'user' && looksLikeExecutionTurn(llmUserText(last.content))) return 'required'
  return 'auto'
}

/** 深拷贝 parameters，补齐 Responses/OpenAI strict：required 含全部键、additionalProperties:false、可选改 null */
export function withStrictParameters(parameters: Record<string, unknown>): Record<string, unknown> {
  return ensureStrictJsonSchema(parameters)
}

/**
 * 为上游准备 tools：
 * - function.strict: true
 * - parameters 满足 OpenAI structured outputs（required 全键 + additionalProperties:false）
 */
export function prepareStrictOpenAiTools(tools: LlmOpenAiTool[]): LlmOpenAiTool[] {
  return prepareOpenAiTools(tools, { strict: true })
}

/**
 * OpenAI Chat Completions tools。
 * `strict: true` 会让部分自托管 vLLM（DeepSeek-V4 等）在 HTTP 200 的 SSE 里回 `server_error`。
 */
export function prepareOpenAiTools(
  tools: LlmOpenAiTool[],
  opts?: { strict?: boolean },
): LlmOpenAiTool[] {
  const strict = opts?.strict !== false
  return tools.map((t) => ({
    type: 'function' as const,
    function: {
      name: t.function.name,
      description: t.function.description,
      ...(strict ? { strict: true as const } : {}),
      parameters: strict
        ? withStrictParameters(t.function.parameters ?? { type: 'object', properties: {} })
        : (t.function.parameters ?? { type: 'object', properties: {} }),
    },
  }))
}

/** Anthropic：required → any，其余 → auto */
export function toAnthropicToolChoice(
  choice: LlmToolChoice,
): { type: 'auto' } | { type: 'any' } | { type: 'none' } {
  if (choice === 'required') return { type: 'any' }
  if (choice === 'none') return { type: 'none' }
  return { type: 'auto' }
}
