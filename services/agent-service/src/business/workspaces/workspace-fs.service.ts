// 工作区目录 fs：浏览与单层创建（含 Git 初始化）。controller 只做入参转发与错误映射。
import { createHash } from 'node:crypto'
import { promises as fsp } from 'node:fs'
import { dirname, isAbsolute, normalize, parse, resolve, sep } from 'node:path'
import { Injectable } from '@nestjs/common'
import type { BrowseDirectoryResult, CreateWorkspaceDirectoryResult } from '@waw/shared-types'
import { initializeWorkspaceGit } from './workspace-git-init'
import { layerLogger } from '../../shared/logger'

const log = layerLogger('workspace-fs', 'sys', 'basic')

/** 入参/环境不满足创建条件；controller 映射为 400。 */
export class WorkspaceFsError extends Error {}

@Injectable()
export class WorkspaceFsService {
  /** 目录浏览：只读列出指定路径下的子目录（新建/编辑工作区选绝对路径用）。全盘可浏览。 */
  async browse(path?: string): Promise<BrowseDirectoryResult> {
    const raw =
      typeof path === 'string' && path.trim() ? path.trim() : parse(resolve(process.cwd())).root
    // 相对路径按文件系统/当前盘的根解析：win32 不能拼 '/'（会变成盘符相对路径）。
    const p = normalize(isAbsolute(raw) ? resolve(raw) : resolve(sep, raw))
    log.debug({ path: p }, 'workspace browse start')
    try {
      const st = await fsp.stat(p)
      if (!st.isDirectory()) {
        return {
          path: p,
          parent: dirnameOrNull(p),
          directories: [],
          ok: false,
          error: 'not a directory',
        }
      }
      const dirents = await fsp.readdir(p, { withFileTypes: true })
      const directories = dirents
        .filter((d) => d.isDirectory())
        .filter((d) => d.name !== '.' && d.name !== '..')
        .map((d) => ({ path: resolve(p, d.name), name: d.name }))
        .sort((a, b) => a.name.localeCompare(b.name))
      return { path: p, parent: dirnameOrNull(p), directories, ok: true }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      log.debug({ path: p, err: msg }, 'workspace browse failed')
      return {
        path: p,
        parent: dirnameOrNull(p),
        directories: [],
        ok: false,
        error: msg,
      }
    }
  }

  /** 在已有父目录中创建单层工作区根；禁止路径穿越、递归创建和覆盖。 */
  async createDirectory(
    rawParentPath: unknown,
    rawName: unknown,
  ): Promise<CreateWorkspaceDirectoryResult> {
    const parentPath = typeof rawParentPath === 'string' ? rawParentPath.trim() : ''
    const name = typeof rawName === 'string' ? rawName.trim() : ''
    if (!parentPath || !isAbsolute(parentPath)) {
      throw new WorkspaceFsError('parentPath must be an absolute directory')
    }
    if (!isSingleDirectoryName(name)) {
      throw new WorkspaceFsError('name must be a single directory name')
    }

    const parent = normalize(resolve(parentPath))
    try {
      const stat = await fsp.stat(parent)
      if (!stat.isDirectory()) {
        throw new WorkspaceFsError('parentPath is not a directory')
      }
      const path = resolve(parent, name)
      if (!isDirectChildPath(parent, path)) {
        throw new WorkspaceFsError('invalid directory path')
      }
      await fsp.mkdir(path)
      try {
        await initializeWorkspaceGit(path)
      } catch (err) {
        await fsp.rm(path, { recursive: true, force: true }).catch(() => undefined)
        throw new WorkspaceFsError(
          `failed to initialize Git repository: ${err instanceof Error ? err.message : String(err)}`,
        )
      }
      log.info(
        {
          parentId: rootLogId(parent),
          rootId: rootLogId(path),
          event: 'workspace.directory.created',
        },
        'workspace directory created with Git initialized',
      )
      return { path }
    } catch (err) {
      if (err instanceof WorkspaceFsError) throw err
      throw new WorkspaceFsError(err instanceof Error ? err.message : String(err))
    }
  }
}

function rootLogId(root: string): string {
  return createHash('sha256').update(root).digest('hex').slice(0, 12)
}

function isSingleDirectoryName(name: string): boolean {
  return Boolean(name) && name !== '.' && name !== '..' && !/[\\/]/.test(name)
}

/**
 * child 是否为 parent 的直接子项（单层）。
 * 注意盘符根 / UNC 根本身带尾分隔符（`D:\`、`\\server\share\`），直接拼 `parent + sep`
 * 会产生双分隔符而恒假；先归一尾分隔符再比较。win32 按大小写不敏感比较。
 */
export function isDirectChildPath(parent: string, child: string): boolean {
  if (parent === child) return false
  const base = parent.endsWith(sep) ? parent : parent + sep
  const caseInsensitive = process.platform === 'win32'
  const needle = caseInsensitive ? base.toLowerCase() : base
  const haystack = caseInsensitive ? child.toLowerCase() : child
  if (!haystack.startsWith(needle)) return false
  // 余下部分不能再含分隔符，否则是更深层路径。
  return !haystack.slice(needle.length).includes(sep)
}

function dirnameOrNull(p: string): string | null {
  // path.dirname 在根（'/' 或 'C:\'）返回自身；不要按分隔符拆分重组，
  // 那会在 win32 产出 `\D:` 这类非法父路径。
  const parent = dirname(p)
  return parent === p ? null : parent
}
