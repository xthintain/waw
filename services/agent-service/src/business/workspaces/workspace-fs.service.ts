// 工作区目录 fs：浏览与单层创建（含 Git 初始化）。controller 只做入参转发与错误映射。
import { createHash } from 'node:crypto'
import { promises as fsp } from 'node:fs'
import { isAbsolute, normalize, resolve, sep } from 'node:path'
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
    let p = typeof path === 'string' && path.trim() ? path.trim() : '/'
    if (!isAbsolute(p)) p = '/' + p.replace(/^[\\/]+/, '')
    p = normalize(resolve(p))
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

function isDirectChildPath(parent: string, child: string): boolean {
  if (parent === sep) return child !== parent && child.startsWith(sep)
  return child.startsWith(parent + sep)
}

function dirnameOrNull(p: string): string | null {
  if (p === '/' || p === sep) return null
  const parent = p.split(sep).filter(Boolean).slice(0, -1).join(sep)
  return parent ? sep + parent : '/'
}
