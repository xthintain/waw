/**
 * The title mechanism: naming the conversation the user sees in the sidebar.
 *
 * Its switch is meaningful even though it owns a single tool — with it off, the
 * model does not rename the thread, and the sidebar keeps whatever the user (or
 * the first message) put there. Nothing is persisted by this plugin; the host's
 * sink decides where a title lives (the feed writes it to the JSONL meta).
 */
import type { BundledPlugin } from '../../plugin/bundled.js'
import { TITLE_TOOL_NAME, titleTools } from './tools.js'
import { registerTools } from '../register-tools.js'

export const titlePlugin: BundledPlugin = {
  name: 'title',
  summary: '会话标题（session::set_title）：一次早期重命名，写侧栏',
  factory(api, host) {
    api.modules.declare({
      id: 'title',
      summary:
        '会话标题：模型在意图明确时把侧栏标题改成 ≤40 字摘要（session::set_title）。关掉则保持现有标题。',
      owns: { tools: [TITLE_TOOL_NAME] },
    })
    const registered = registerTools(host, titleTools(host))
    if (!registered.ok) {
      throw new Error(`title tool could not be registered: ${registered.reason ?? 'unknown'}`)
    }
    return () => {
      host.tools.unregister(TITLE_TOOL_NAME)
    }
  },
}
