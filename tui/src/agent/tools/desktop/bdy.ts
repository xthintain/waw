/**
 * `bdy::*` — Baidu Netdisk commands, through the host's bdy-core child.
 *
 * Split out of `sandbox-bdy.ts`: the sandbox pack (envd, e2b) and the netdisk
 * pack shared a file name and nothing else. This half is the one that talks to a
 * child process, and it has three distinct failure modes that must read
 * differently to a user:
 *
 *   no port      → this host has no bdy-core wired at all
 *   unavailable  → bdy-core was not built (the port says how to build it)
 *   call error   → bdy-core answered with a reason (not logged in, expired, a
 *                  bad path). Those pass through, because Go's messages already
 *                  name the path and paraphrasing them loses it.
 *
 * The tools stay REGISTERED without a port. A name that vanishes from the
 * catalogue teaches the model the capability does not exist, which is a worse
 * lie than "this host is not wired".
 */
import type { ToolRegistry } from '../../tool-registry.js'
import type { BdyNetdiskPort, BdyNetdiskTransfer, BdySpace } from '../../desktop-ports/types.js'
import { toolConfirmRequiredResult } from '../../approval.js'
import { jsonResult, textResult } from '../_result.js'

const SPACE = {
  type: 'string' as const,
  description:
    'cmd=应用沙箱 /apps/baiduyunStorage（默认，对齐 bdy cmd）；home=整盘（对齐 bdy home）',
  enum: ['cmd', 'home'],
}

type BdyToolName = 'bdy::ls' | 'bdy::search' | 'bdy::mkdir' | 'bdy::rm' | 'bdy::cp' | 'bdy::mv'

interface BdyToolDef {
  name: BdyToolName
  description: string
  usage: string
  properties: Record<string, unknown>
  required?: string[]
}

export const BDY_TOOLS: readonly BdyToolDef[] = [
  {
    name: 'bdy::ls',
    description: '列出百度网盘目录。默认 cmd 空间（/apps/baiduyunStorage）；相对路径相对该根。',
    usage: '列网盘目录。默认 /apps/baiduyunStorage；整盘用 space=home。',
    properties: {
      path: { type: 'string', description: '目录路径，缺省为空间根' },
      space: SPACE,
    },
  },
  {
    name: 'bdy::search',
    description: '按文件名关键字搜索百度网盘（远程 search，递归）。默认 cmd 空间。',
    usage: '网盘文件名搜索；key 必填，path 为起始目录。',
    properties: {
      key: { type: 'string', description: '搜索关键字' },
      path: { type: 'string', description: '搜索起始目录，缺省为空间根' },
      space: SPACE,
    },
    required: ['key'],
  },
  {
    name: 'bdy::mkdir',
    description: '在百度网盘创建目录（默认 -p 创建父目录）。对齐 bdy cmd mkdir。',
    usage: '创建网盘目录；默认递归创建父目录。',
    properties: {
      path: { type: 'string', description: '要创建的远程目录' },
      parents: { type: 'boolean', description: '是否创建父目录，默认 true' },
      space: SPACE,
    },
    required: ['path'],
  },
  {
    name: 'bdy::rm',
    description: '删除百度网盘文件或目录。对齐 bdy cmd rm/delete（filemanager delete）。',
    usage: '删除网盘路径；给 path 或 paths。不可恢复，路径必须明确。',
    properties: {
      path: { type: 'string', description: '单个路径' },
      paths: { type: 'array', items: { type: 'string' }, description: '多个路径' },
      space: SPACE,
    },
  },
  {
    name: 'bdy::cp',
    description: '复制百度网盘文件/目录（filemanager copy）。to 以 / 结尾视为目标目录。',
    usage: '复制网盘对象；to 以 / 结尾则放到该目录并保留原名。',
    properties: {
      from: { type: 'string', description: '源路径' },
      to: { type: 'string', description: '目标路径或目录（目录请以 / 结尾）' },
      space: SPACE,
    },
    required: ['from', 'to'],
  },
  {
    name: 'bdy::mv',
    description: '移动/重命名百度网盘文件/目录（filemanager move）。to 以 / 结尾视为目标目录。',
    usage: '移动或重命名网盘对象；to 以 / 结尾则移入该目录。',
    properties: {
      from: { type: 'string', description: '源路径' },
      to: { type: 'string', description: '目标路径或目录（目录请以 / 结尾）' },
      space: SPACE,
    },
    required: ['from', 'to'],
  },
]

/**
 * Turn bdy-core's refusal into the instruction that fixes it.
 *
 * Only the three states a user can ACT on are translated; everything else is
 * passed through, because Go already says which path was wrong and in what way.
 */
export function netdiskErrorText(name: string, message: string): string {
  if (/waiting for netdisk credentials/i.test(message)) {
    return `${name}：未登录百度网盘。请打开 设置 → 百度网盘 扫码登录后重试。`
  }
  if (/netdisk credentials expired/i.test(message)) {
    return `${name}：网盘凭据已过期，请在 设置 → 百度网盘 重新扫码登录。`
  }
  if (/timed? ?out|timeout/i.test(message)) {
    return (
      `${name}：网盘请求超时，未确认是否已生效。` +
      '先用 bdy::ls 核对目标目录，再决定是否重试（重复的 rm/cp/mv 会产生第二次操作）。'
    )
  }
  return `${name}：${message}`
}

function spaceOf(raw: unknown): BdySpace | undefined {
  const value = String(raw ?? '')
    .trim()
    .toLowerCase()
  if (value === 'home') return 'home'
  if (value === 'cmd') return 'cmd'
  return undefined
}

function transferArgs(args: Record<string, unknown>): BdyNetdiskTransfer {
  const space = spaceOf(args.space)
  return {
    from: String(args.from ?? '').trim(),
    to: String(args.to ?? '').trim(),
    ...(space ? { space } : {}),
  }
}

const CMD_SPACE_ROOT = '/apps/baiduyunStorage'

function normalizeCloudPath(raw: string, space: BdySpace | undefined): string | null {
  const normalizedSpace = space === 'home' ? 'home' : 'cmd'
  const trimmed = raw.trim()
  if (!trimmed || trimmed === '.') return normalizedSpace === 'home' ? '/' : CMD_SPACE_ROOT
  let path = trimmed.replace(/\\/g, '/')
  const trailing = path.endsWith('/')
  if (!path.startsWith('/')) {
    path = normalizedSpace === 'home' ? `/${path}` : `${CMD_SPACE_ROOT}/${path}`
  }
  const parts: string[] = []
  for (const segment of path.split('/')) {
    if (!segment || segment === '.') continue
    if (segment === '..') {
      parts.pop()
      continue
    }
    parts.push(segment)
  }
  let cleaned = `/${parts.join('/')}`
  if (trailing && cleaned !== '/') cleaned += '/'
  if (
    normalizedSpace === 'cmd' &&
    cleaned !== CMD_SPACE_ROOT &&
    !cleaned.startsWith(`${CMD_SPACE_ROOT}/`)
  ) {
    return null
  }
  return cleaned
}

/** Mirror bdy-core's splitDest so the tool layer can check for an existing target. */
function destinationOf(input: BdyNetdiskTransfer): { dir: string; name: string } | null {
  const src = normalizeCloudPath(input.from, input.space)
  const dest = normalizeCloudPath(input.to, input.space)
  if (!src || !dest) return null
  const srcName = src.replace(/\/+$/, '').split('/').pop() ?? ''
  if (dest.endsWith('/')) {
    const dir = dest.replace(/\/+$/, '') || '/'
    return srcName ? { dir, name: srcName } : null
  }
  const slash = dest.lastIndexOf('/')
  const dir = slash <= 0 ? '/' : dest.slice(0, slash)
  const name = dest.slice(slash + 1)
  return name ? { dir, name } : null
}

function explicitOverwrite(args: Record<string, unknown>): boolean {
  if (args.overwrite === true || args.force === true) return true
  const ondup = String(args.ondup ?? args.onDup ?? '')
    .trim()
    .toLowerCase()
  return ondup === 'overwrite' || ondup === 'force'
}

function normalizeSpaceLabel(space: BdySpace | undefined): string {
  return space === 'home' ? 'home' : 'cmd'
}

export function registerDesktopBdyTools(registry: ToolRegistry, bdy?: BdyNetdiskPort): void {
  /** The reason a call cannot run, or undefined when the port is ready. */
  const unavailable = (name: string): string | undefined => {
    if (!bdy) {
      return (
        `${name}：当前宿主未接线 bdy-core（网盘命令需要宿主拥有 bdy-core 子进程）。` +
        'CLI 与未注入该端口的宿主都会这样回答；桌面宿主提供该能力。'
      )
    }
    if (bdy.available()) return undefined
    return `${name}：${bdy.unavailableReason() || '当前机器上没有可用的 bdy-core'}`
  }

  for (const def of BDY_TOOLS) {
    registry.upsert(
      {
        name: def.name,
        description: def.description,
        inputSchema: {
          type: 'object',
          properties: def.properties,
          ...(def.required ? { required: def.required } : {}),
        },
        usage: def.usage,
        source: 'builtin',
        // Netdisk paths are CLOUD paths, not workspace paths: the remote router
        // must never treat one as a workspace-scoped call and send it to the
        // bound machine (whose adapters do not implement it).
        scope: 'host',
        category: 'bdy',
      },
      async (args, ctx) => {
        const blocked = unavailable(def.name)
        if (blocked) return textResult(blocked, true)
        const port = bdy!
        const space = spaceOf(args.space)
        try {
          switch (def.name) {
            case 'bdy::ls': {
              const path = String(args.path ?? '').trim()
              const result = await port.ls({
                ...(path ? { path } : {}),
                ...(space ? { space } : {}),
              })
              return jsonResult(result)
            }
            case 'bdy::search': {
              const key = String(args.key ?? '').trim()
              if (!key) return textResult('key is required', true)
              const path = String(args.path ?? '').trim()
              const result = await port.search({
                key,
                ...(path ? { path } : {}),
                ...(space ? { space } : {}),
              })
              return jsonResult(result)
            }
            case 'bdy::mkdir': {
              const path = String(args.path ?? '').trim()
              if (!path) return textResult('path is required', true)
              const result = await port.mkdir({
                path,
                ...(typeof args.parents === 'boolean' ? { parents: args.parents } : {}),
                ...(space ? { space } : {}),
              })
              return jsonResult(result)
            }
            case 'bdy::rm': {
              const paths = Array.isArray(args.paths)
                ? args.paths.filter((p): p is string => typeof p === 'string' && p.trim() !== '')
                : []
              const path = String(args.path ?? '').trim()
              if (paths.length === 0 && !path) return textResult('path or paths is required', true)
              const allPaths = [...(path ? [path] : []), ...paths]
              const spaceLabel = normalizeSpaceLabel(space)
              if (!ctx.confirmApproved) {
                return toolConfirmRequiredResult(
                  'bdy::rm',
                  `Permanently delete ${allPaths.length} item(s) from Baidu Netdisk space "${spaceLabel}"?\n\n` +
                    allPaths.map((item) => `- ${item}`).join('\n'),
                )
              }
              const result = await port.rm({
                ...(path ? { path } : {}),
                ...(paths.length ? { paths } : {}),
                ...(space ? { space } : {}),
              })
              return jsonResult(result)
            }
            case 'bdy::cp':
            case 'bdy::mv': {
              const input = transferArgs(args)
              if (!input.from || !input.to) return textResult('from and to are required', true)
              const spaceLabel = normalizeSpaceLabel(space)
              const dest = destinationOf(input)
              let conflict = false
              if (dest) {
                try {
                  const listing = await port.ls({
                    path: dest.dir,
                    ...(space ? { space } : {}),
                  })
                  conflict = listing.entries.some(
                    (entry) =>
                      entry.name === dest.name || entry.path === `${dest.dir}/${dest.name}`,
                  )
                } catch {
                  // The destination check is best-effort; the transfer itself still reports errors.
                }
              }
              const overwrite = explicitOverwrite(args)
              const risky = space === 'home' || overwrite || conflict
              if (risky && !ctx.confirmApproved) {
                const reasons = [
                  ...(space === 'home' ? ['space is home (the whole drive)'] : []),
                  ...(overwrite ? ['overwrite requested'] : []),
                  ...(conflict && dest
                    ? [`destination already exists: ${dest.dir.replace(/\/$/, '')}/${dest.name}`]
                    : []),
                ]
                const operation = def.name === 'bdy::cp' ? 'Copy' : 'Move'
                const prompt =
                  `${operation} in Baidu Netdisk space "${spaceLabel}"?\n` +
                  `from: ${input.from}\nto: ${input.to}\n` +
                  (dest ? `destination: ${dest.dir.replace(/\/$/, '')}/${dest.name}\n` : '') +
                  `Note: ${reasons.join('; ')}. An existing destination can be overwritten.`
                return toolConfirmRequiredResult(def.name, prompt)
              }
              return jsonResult(
                def.name === 'bdy::cp' ? await port.cp(input) : await port.mv(input),
              )
            }
          }
        } catch (err) {
          const message = err instanceof Error ? err.message : String(err)
          return jsonResult({ error: netdiskErrorText(def.name, message) }, true)
        }
      },
    )
  }
}
