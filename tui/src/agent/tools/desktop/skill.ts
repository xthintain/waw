/**
 * Desktop registration of `skill::read`.
 *
 * The tool definition is frozen here and execution is handled by the Rust
 * `waw-tools` runtime.
 */
import type { ToolRegistry } from '../../tool-registry.js'
import type { DesktopToolPorts } from '../../desktop-ports/types.js'
import type { ToolDefinition } from '../../types.js'
import { rustOnlyHandler } from '../_result.js'

export const SKILL_READ_TOOL = 'skill::read'

const SKILL_READ_DEF: ToolDefinition = {
  name: SKILL_READ_TOOL,
  description:
    '读取已安装的 skill 书（内置 / GitHub / ClawHub）：默认读 SKILL.md，也可读书内其他文件（如 references/*.md）。skill 不是工具，装了之后用这个读，再照它做。',
  inputSchema: {
    type: 'object',
    properties: {
      id: { type: 'string', description: 'skill id（plugin::list 返回的 id）' },
      file: {
        type: 'string',
        description: '书内相对路径，默认 SKILL.md；例如 references/forms.md',
      },
      maxChars: {
        type: 'number',
        description: '最多返回多少字符，默认 32000，上限 64000',
      },
    },
    required: ['id'],
  },
  usage: '读取已安装 skill 的书内文件（默认 SKILL.md）；skill 不是工具，读它再照做。',
  source: 'builtin',
  category: 'plugin',
}

export function registerDesktopSkillTools(registry: ToolRegistry, _ports?: DesktopToolPorts): void {
  registry.upsert(SKILL_READ_DEF, rustOnlyHandler(SKILL_READ_TOOL))
}
