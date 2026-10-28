/**
 * The memory mechanism: a local knowledge graph the model writes to.
 *
 * Why it is a plugin rather than a tool file: it OWNS state and persistence. The
 * graph is a JSONL file beside the config directory, every call reads and rewrites
 * it, and "is memory on" is a question a user reasonably asks in `/modules`. As a
 * tool family registered inline, it had no owner, so it could neither be switched
 * off nor pointed at from a panel.
 *
 * WHAT THE SWITCH MEANS
 *
 * Off hides the `mem::*` tools; the file is untouched. Memory that disappeared
 * when a switch flipped would be a data-loss surprise, and the web runtime has the
 * same rule.
 */
import type { BundledPlugin } from '../../plugin/bundled.js'
import { MEMORY_TOOL_NAMES, registerMemoryTools } from './tools.js'

export const memoryPlugin: BundledPlugin = {
  name: 'memory',
  summary: '本地知识图谱记忆（mem::*），JSONL 落盘',
  factory(api, host) {
    api.modules.declare({
      id: 'memory',
      summary:
        '知识图谱记忆：实体、关系、观察（mem::*）。关掉只是不再向模型提供这些工具；已有 memory.jsonl 保留，再打开即恢复。',
      owns: { tools: [...MEMORY_TOOL_NAMES] },
    })
    const registered = registerMemoryTools(host, host.paths.configDir)
    if (!registered.ok) {
      throw new Error(`memory tools could not be registered: ${registered.reason ?? 'unknown'}`)
    }
    return () => {
      for (const name of MEMORY_TOOL_NAMES) host.tools.unregister(name)
    }
  },
}
