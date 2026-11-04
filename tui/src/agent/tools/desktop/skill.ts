/**
 * `skill::read` — the model's only door into an installed skill book.
 *
 * Skill books live under `~/.waw/tui/skills`, which is outside the workspace root
 * and therefore unreachable by `fs::*`. Reading through the hub instead keeps the
 * book's own provenance (name, files, source) attached to what comes back, and
 * confines every path to the book's directory.
 */
import type { ToolRegistry } from '../../tool-registry.js'
import type { DesktopToolPorts } from '../../desktop-ports/types.js'
import { readSkillFile } from '../../../plugin-hub/skill-book/index.js'
import { jsonResult, textResult } from '../_result.js'

export function registerDesktopSkillTools(registry: ToolRegistry, ports: DesktopToolPorts): void {
  registry.upsert(
    {
      name: 'skill::read',
      description:
        '读取已安装的 skill 书（GitHub / ClawHub 安装）：默认读 SKILL.md，也可读书内其他文件（如 references/*.md）。skill 不是工具，装了之后用这个读，再照它做。',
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
    },
    async (args) => {
      const id = String(args.id ?? '').trim()
      if (!id) return textResult('id is required', true)
      const server = ports.plugins.listServers().find((s) => s.id === id)
      if (!server || server.transport !== 'file') {
        return textResult(`unknown skill: ${id} — use plugin::list to see installed skills`, true)
      }
      const status = ports.plugins.status().find((s) => s.id === id)
      if (status && !status.enabled) {
        return textResult(`skill "${id}" is disabled — enable it in /plugins first`, true)
      }
      const file = typeof args.file === 'string' && args.file.trim() ? args.file.trim() : undefined
      const maxChars = typeof args.maxChars === 'number' ? args.maxChars : undefined
      try {
        const res = readSkillFile({
          skillsDir: ports.config.skillsDir,
          id,
          ...(file ? { file } : {}),
          ...(maxChars ? { maxChars } : {}),
        })
        return jsonResult({
          id,
          name: server.name,
          file: res.file,
          content: res.content,
          truncated: res.truncated,
          files: server.skill?.files ?? [],
        })
      } catch (err) {
        return textResult(
          `${err instanceof Error ? err.message : String(err)}（可用文件：${(server.skill?.files ?? []).join(', ') || 'SKILL.md'}）`,
          true,
        )
      }
    },
  )
}
