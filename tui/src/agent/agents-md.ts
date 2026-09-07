// 复制自 agent-service@8cce5c34 agents/agents-md.ts（fork，剪除面无）。
// 工作区 AGENTS.md / CLAUDE.md 发现与 Grok 式注入格式。
import { existsSync, readFileSync, statSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { layerLogger } from '../logging/index.js'

const log = layerLogger('agents-md', 'run', 'basic')

export interface AgentConfigFile {
  fileName: string
  filePath: string
  content: string
}

/** 对齐 grok CompatConfig::agent_filenames（常用项；不含全量 vendor 扫描）。 */
const AGENT_FILENAMES = ['AGENTS.md', 'CLAUDE.md', 'Claude.md', '.claude/CLAUDE.md'] as const

/** 单文件上限，避免异常大文件撑爆上下文 */
const MAX_FILE_CHARS = 80_000
/** 全部项目指令合计上限 */
const MAX_TOTAL_CHARS = 120_000

const SYSTEM_REMINDER_TAG_RE = /<(\s*\/?\s*system[-_]reminder)/gi

/** 防止 AGENTS.md 正文伪造 / 打断 harness 的 system-reminder 标签 */
export function neutralizeReminderTags(content: string): string {
  return content.replace(SYSTEM_REMINDER_TAG_RE, '&lt;$1')
}

function collectNamedFilesInDir(dir: string): AgentConfigFile[] {
  const out: AgentConfigFile[] = []
  for (const name of AGENT_FILENAMES) {
    const filePath = join(dir, name)
    if (!existsSync(filePath)) continue
    try {
      if (!statSync(filePath).isFile()) continue
      let content = readFileSync(filePath, 'utf8')
      if (content.length > MAX_FILE_CHARS) {
        content = `${content.slice(0, MAX_FILE_CHARS)}\n…[截断]`
      }
      out.push({
        fileName: name.includes('/') ? name.split('/').pop()! : name,
        filePath: resolve(filePath),
        content,
      })
    } catch {
      /* ignore unreadable */
    }
  }
  return out
}

/**
 * 从 workspaceRoot 向上收集项目指令文件，再按「根 → 当前目录」排序
 *（更深路径排在后面，冲突时更深优先 —— 对齐 Grok 文案）。
 */
export function loadAgentsMdFiles(workspaceRoot: string): AgentConfigFile[] {
  log.debug({ workspaceRoot }, 'load agents md start')
  const root = resolve(workspaceRoot)
  if (!existsSync(root)) return []

  const chain: string[] = []
  let cur = root
  for (;;) {
    chain.push(cur)
    const parent = dirname(cur)
    if (parent === cur) break
    // 到含 .git 的祖先后再停（下一层仍收集当前层已 push 的）
    if (existsSync(join(cur, '.git'))) {
      // 继续向上一层只为「仓库根」；已在 chain，再收集父目录则超出 repo —— 停
      break
    }
    cur = parent
    // 安全：最多 32 层
    if (chain.length >= 32) break
  }

  // chain[0]=cwd/workspace，chain[last]=最高祖先 → 反转为根→叶
  const dirsRootToLeaf = [...chain].reverse()
  const seen = new Set<string>()
  const files: AgentConfigFile[] = []
  let total = 0
  for (const dir of dirsRootToLeaf) {
    for (const f of collectNamedFilesInDir(dir)) {
      if (seen.has(f.filePath)) continue
      seen.add(f.filePath)
      if (total + f.content.length > MAX_TOTAL_CHARS) {
        const remain = Math.max(0, MAX_TOTAL_CHARS - total)
        if (remain < 64) return files
        files.push({ ...f, content: `${f.content.slice(0, remain)}\n…[合计截断]` })
        return files
      }
      total += f.content.length
      files.push(f)
    }
  }
  log.debug({ workspaceRoot, count: files.length, totalChars: total }, 'load agents md done')
  return files
}

/**
 * 格式化为 Grok `format_agents_md_section` 风格的 `<system-reminder>` 块。
 * 无文件时返回 null。
 */
export function formatAgentsMdReminder(configs: AgentConfigFile[]): string | null {
  if (configs.length === 0) return null

  const parts: string[] = [
    '<system-reminder>',
    "As you answer the user's questions, you can use the following context (ordered from repo root to current directory - deeper files take precedence on conflicts):",
  ]

  for (const config of configs) {
    parts.push(`\n## From: ${neutralizeReminderTags(config.filePath)}`)
    parts.push(neutralizeReminderTags(config.content))
  }

  parts.push(
    '\nFollow these instructions exactly. When working in subdirectories not listed above, check for additional project instruction files (AGENTS.md, Claude.md, etc.).',
  )
  parts.push('</system-reminder>')
  return parts.join('\n')
}

/** workspaceRoot → 可注入的 project_instructions 文本（或 null） */
export function buildAgentsMdReminderForWorkspace(workspaceRoot: string): string | null {
  return formatAgentsMdReminder(loadAgentsMdFiles(workspaceRoot))
}
