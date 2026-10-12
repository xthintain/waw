import { execFileSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { Inject, Injectable } from '@nestjs/common'
import { WorkspaceSettingsService } from '@desktop/settings/workspace-settings.service'
import { rootLogger } from '@desktop/shared/logger'

const log = rootLogger.child({ module: 'git-info' })

export interface GitWorkspaceInfo {
  branch?: string
  remote?: string
}

@Injectable()
export class GitInfoService {
  constructor(
    @Inject(WorkspaceSettingsService) private readonly workspaceSettings: WorkspaceSettingsService,
  ) {}

  /** 读取当前工作区 Git 分支（非 git 仓库时返回空） */
  readWorkspaceGit(): GitWorkspaceInfo {
    return this.readAt(this.workspaceSettings.peekWorkspaceRoot())
  }

  private readAt(root: string): GitWorkspaceInfo {
    const gitDir = join(root, '.git')
    if (!existsSync(gitDir)) {
      return {}
    }
    try {
      const branch = execFileSync('git', ['rev-parse', '--abbrev-ref', 'HEAD'], {
        cwd: root,
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'ignore'],
        windowsHide: true,
      }).trim()
      let remote: string | undefined
      try {
        remote = execFileSync('git', ['remote', 'get-url', 'origin'], {
          cwd: root,
          encoding: 'utf8',
          stdio: ['ignore', 'pipe', 'ignore'],
          windowsHide: true,
        }).trim()
      } catch {
        remote = undefined
      }
      return { branch: branch || undefined, remote }
    } catch (err) {
      log.debug({ err, root }, 'git info unavailable')
      return {}
    }
  }
}
