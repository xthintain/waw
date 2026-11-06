/**
 * The title mechanism: naming the conversation the user sees in the sidebar.
 *
 * Its switch is meaningful even though it owns a single tool — with it off, the
 * model does not rename the thread, and the sidebar keeps whatever the user (or
 * the first message) put there. Nothing is persisted by this plugin; the host's
 * sink decides where a title lives (the feed writes it to the JSONL meta).
 *
 * The tool alone was not enough. Among a hundred advertised tools an optional
 * rename is the first thing a model drops, so recent conversations kept the raw
 * first user message. The section below is what makes the rename a rule the
 * prompt states, not a tool the model has to notice; it rides the same module
 * switch, so turning titles off also stops the instruction.
 */
import type { BundledPlugin } from '../../plugin/bundled.js'
import { TITLE_TOOL_NAME, titleTools } from './tools.js'
import { registerTools } from '../register-tools.js'

const PROMPT_SECTION = `## 会话命名
本对话第一次回复时，先调用一次 \`session::set_title\`，用不超过 20 个字的中文概括用户要做的事（如「排查网关超时」）。侧栏只显示这个名字，用户靠它找回对话；即使当前标题已是用户原话，也要改。之后不要再调用。`

export const titlePlugin: BundledPlugin = {
  name: 'title',
  summary: '会话标题（session::set_title）：一次早期重命名，写侧栏',
  factory(api, host) {
    api.modules.declare({
      id: 'title',
      summary:
        '会话标题：模型在意图明确时把侧栏标题改成 ≤40 字摘要（session::set_title）。关掉则保持现有标题。',
      owns: { tools: [TITLE_TOOL_NAME], promptSections: ['session-title'] },
    })
    const prompt = api.prompt.section('session-title', PROMPT_SECTION)
    if (!prompt.ok) {
      throw new Error(`title prompt section could not be installed: ${prompt.reason ?? 'unknown'}`)
    }
    const registered = registerTools(host, titleTools(host))
    if (!registered.ok) {
      throw new Error(`title tool could not be registered: ${registered.reason ?? 'unknown'}`)
    }
    return () => {
      api.prompt.section('session-title', null)
      host.tools.unregister(TITLE_TOOL_NAME)
    }
  },
}
