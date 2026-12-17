/**
 * `skill::read` — the model's only door into an installed skill book.
 *
 * Skill books live under `<configDir>/skills`, which is outside the workspace
 * root and therefore unreachable by `fs::*`. Reading through the hub instead
 * keeps the book's own provenance (name, files, source) attached to what comes
 * back, and confines every path to the book's directory.
 *
 * BUILT-IN, not a desktop tool. The prompt index advertises skills in every
 * mode, so the tool that reads them has to exist in every mode too: a CLI that
 * names a book and offers no way to open it is worse than one that never
 * mentioned it. It only needs the skills directory and the hub's read surface,
 * so both the CLI and the desktop registrars call this.
 */
import type { PluginServer, ServerStatus } from '../../plugin-hub/types.js'
import type { ToolDefinition, ToolHandler } from '../types.js'
import { readSkillFile } from '../../plugin-hub/skill-book/index.js'
import { jsonResult, textResult } from './_result.js'

export const SKILL_READ_TOOL = 'skill::read'

export interface SkillReadDeps {
  skillsDir: string
  hub: {
    listServers(): PluginServer[]
    status(): ServerStatus[]
  }
}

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

export function createSkillReadHandler(deps: SkillReadDeps): ToolHandler {
  return async (args) => {
    const id = String(args.id ?? '').trim()
    if (!id) return textResult('id is required', true)
    const server = deps.hub.listServers().find((s) => s.id === id)
    if (!server || server.transport !== 'file') {
      return textResult(unknownSkillMessage(id, availableSkillIds(deps)), true)
    }
    const status = deps.hub.status().find((s) => s.id === id)
    if (status && !status.enabled) {
      return textResult(`skill "${id}" is disabled — enable it in /plugins first`, true)
    }
    const file = typeof args.file === 'string' && args.file.trim() ? args.file.trim() : undefined
    const maxChars = typeof args.maxChars === 'number' ? args.maxChars : undefined
    try {
      const res = readSkillFile({
        skillsDir: deps.skillsDir,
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
  }
}

/** Enabled file-backed skill ids, in the hub's own order. */
function availableSkillIds(deps: SkillReadDeps): string[] {
  const statuses = deps.hub.status()
  return deps.hub
    .listServers()
    .filter((s) => s.transport === 'file')
    .filter((s) => {
      const status = statuses.find((x) => x.id === s.id)
      return !status || status.enabled !== false
    })
    .map((s) => s.id)
}

/**
 * Shared wording with `native/waw-tools/src/tools/skill.rs`: keep the base
 * sentence identical and append the available ids only when there are any.
 */
function unknownSkillMessage(id: string, available: string[]): string {
  const base = `unknown skill: ${id} — see installed skills in /plugins (or plugin::list in the desktop surface)`
  if (available.length === 0) return base
  return `${base}（可用 skill id：${available.join(', ')}）`
}

export function registerSkillReadTool(
  register: (def: ToolDefinition, handler: ToolHandler) => void,
  deps: SkillReadDeps,
): void {
  register(SKILL_READ_DEF, createSkillReadHandler(deps))
}
