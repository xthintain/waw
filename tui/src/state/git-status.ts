// Git 状态读取：分支零 spawn（.git/HEAD 解析，向上冒泡）+ ahead best-effort 一次 git 调用。
// 单职责：纯读取，不缓存不轮询——缓存在 chat-store，刷新时机由 run-controller 决定
//（bootstrap + run 结束），绝不逐帧 spawn。
import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'

export interface GitStatus {
  branch: string
  /** 领先上游提交数（无上游/非 git → 0） */
  ahead: number
}

/** 派生子进程的 git 调用（测试注入假实现；默认 execFileSync 带超时） */
export type GitRunner = (args: string[], cwd: string) => string

const defaultGit: GitRunner = (args, cwd) =>
  execFileSync('git', args, { cwd, encoding: 'utf8', timeout: 1500 }).trim()

/** .git/HEAD 内容 → 分支名：'ref: refs/heads/x' → 'x'；detached → 8 位短哈希；非 git → null */
export function parseGitHead(head: string | null | undefined): string | null {
  const t = head?.trim()
  if (!t) return null
  const ref = t.startsWith('ref:') ? t.slice(4).trim() : t
  return ref.startsWith('refs/heads/') ? ref.slice('refs/heads/'.length) : ref.slice(0, 8)
}

/** 从 root 向上找 .git（最多 4 层；支持 worktree/submodule 的 gitdir 文件） */
function findGitHead(root: string): string | null {
  let dir = root
  for (let i = 0; i < 4; i += 1) {
    const dotGit = path.join(dir, '.git')
    if (existsSync(dotGit)) {
      const head = path.join(dotGit, 'HEAD')
      if (existsSync(head)) return readFileSync(head, 'utf8')
      // .git 是文件（worktree/submodule）：gitdir: <path> 指向真实 git 目录
      const gitdir = readFileSync(dotGit, 'utf8').trim()
      if (gitdir.startsWith('gitdir:')) {
        const h = path.join(path.resolve(dir, gitdir.slice(7).trim()), 'HEAD')
        if (existsSync(h)) return readFileSync(h, 'utf8')
      }
      return null
    }
    const parent = path.dirname(dir)
    if (parent === dir) return null
    dir = parent
  }
  return null
}

/** 读取 git 状态；非 git 仓库 → null。ahead 失败（无上游等）不抛，按 0 计。 */
export function readGitStatus(root: string, run: GitRunner = defaultGit): GitStatus | null {
  const branch = parseGitHead(findGitHead(root))
  if (!branch) return null
  let ahead = 0
  try {
    const n = Number(run(['rev-list', '--count', '@{upstream}..HEAD'], root))
    if (Number.isFinite(n) && n > 0) ahead = Math.floor(n)
  } catch {
    // 无上游/非 git 环境：ahead 未知按 0（只显示分支）
  }
  return { branch, ahead }
}
