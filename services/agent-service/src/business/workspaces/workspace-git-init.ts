// 新建工作区根的本地 Git 初始化：仅写新仓库的 .git/config，不修改用户全局配置。
import { execFile } from 'node:child_process'
import { promises as fs } from 'node:fs'
import { join } from 'node:path'
import { promisify } from 'node:util'

const execFileAsync = promisify(execFile)

export const WORKSPACE_GIT_AUTHOR = {
  name: 'WebUI Agent',
  email: 'agent@localhost',
} as const

export async function initializeWorkspaceGit(root: string): Promise<void> {
  const gitDir = join(root, '.git')
  try {
    await execFileAsync('git', ['init', '--initial-branch=main'], {
      cwd: root,
      windowsHide: true,
    })
    await execFileAsync('git', ['config', '--local', 'user.name', WORKSPACE_GIT_AUTHOR.name], {
      cwd: root,
      windowsHide: true,
    })
    await execFileAsync('git', ['config', '--local', 'user.email', WORKSPACE_GIT_AUTHOR.email], {
      cwd: root,
      windowsHide: true,
    })
  } catch (err) {
    await fs.rm(gitDir, { recursive: true, force: true }).catch(() => undefined)
    throw err
  }
}
