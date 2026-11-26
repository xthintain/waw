// 工作区 AGENTS.md / CLAUDE.md 发现与 Grok 式 post-compact 重注入格式。
import { existsSync, readFileSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { layerLogger } from '../../shared/logger'

const log = layerLogger('agents-md', 'run', 'basic')

export interface AgentConfigFile {
  fileName: string
  filePath: string
  content: string
  /** 项目内没有约定文件时读到的用户全局规则（`~/AGENTS.md`、`~/.claude/CLAUDE.md`）。 */
  global?: boolean
}

/**
 * 用户全局约定文件：只有项目（含父链）一个都没有时才作为回退。
 *
 * `~/AGENTS.md` 是跨 agent 的约定位置，`~/.claude/CLAUDE.md` 是本机 Claude Code
 * 的规则。项目自己的文件永远优先——全局规则可能是为另一个仓库写的。
 */
export function globalAgentFiles(): string[] {
  return [join(homedir(), 'AGENTS.md'), join(homedir(), '.claude', 'CLAUDE.md')]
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

/**
 * 去重键：win32 与 macOS(APFS) 默认大小写不敏感，`CLAUDE.md` / `Claude.md` 会命中同一文件；
 * Linux 大小写敏感、两者可能真实并存，不能无条件小写。
 */
export function pathDedupKey(
  filePath: string,
  platform: NodeJS.Platform = process.platform,
): string {
  return platform === 'win32' || platform === 'darwin' ? filePath.toLowerCase() : filePath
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

function readGlobalFiles(paths: readonly string[]): AgentConfigFile[] {
  const out: AgentConfigFile[] = []
  for (const filePath of paths) {
    if (!existsSync(filePath)) continue
    try {
      if (!statSync(filePath).isFile()) continue
      let content = readFileSync(filePath, 'utf8')
      if (content.length > MAX_FILE_CHARS) {
        content = `${content.slice(0, MAX_FILE_CHARS)}\n…[截断]`
      }
      out.push({
        fileName: filePath.split(/[\\/]/).pop() ?? filePath,
        filePath: resolve(filePath),
        content,
        global: true,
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
export function loadAgentsMdFiles(
  workspaceRoot: string,
  globalFiles: readonly string[] = globalAgentFiles(),
): AgentConfigFile[] {
  log.debug({ workspaceRoot }, 'load agents md start')
  const root = resolve(workspaceRoot)
  if (!existsSync(root)) {
    return readGlobalFiles(globalFiles)
  }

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
      // win32 / macOS 文件系统大小写不敏感：AGENT_FILENAMES 里的 CLAUDE.md / Claude.md
      // 会命中同一文件，按原样比较会重复注入。
      const key = pathDedupKey(f.filePath)
      if (seen.has(key)) continue
      seen.add(key)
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
  if (files.length === 0) {
    // 「项目里没有就读全局」是一条规则：项目（含父链）一个约定文件都没有时，
    // 回退到用户全局约定，而不是让模型在无规则状态下开工。
    const global = readGlobalFiles(globalFiles)
    if (global.length > 0) {
      log.debug({ workspaceRoot, count: global.length }, 'agents md fell back to global files')
      return global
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
    const origin = config.global ? '（全局回退：项目内没有 AGENTS.md / CLAUDE.md）' : ''
    parts.push(`\n## From: ${neutralizeReminderTags(config.filePath)}${origin}`)
    parts.push(neutralizeReminderTags(config.content))
  }

  parts.push(
    '\nFollow these instructions exactly. When working in subdirectories not listed above, check for additional project instruction files (AGENTS.md, Claude.md, etc.).',
  )
  parts.push('</system-reminder>')
  return parts.join('\n')
}

/** workspaceRoot → 可注入的 project_instructions 文本（或 null） */
export function buildAgentsMdReminderForWorkspace(
  workspaceRoot: string,
  globalFiles: readonly string[] = globalAgentFiles(),
): string | null {
  return formatAgentsMdReminder(loadAgentsMdFiles(workspaceRoot, globalFiles))
}
