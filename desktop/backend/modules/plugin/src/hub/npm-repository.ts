// npm 包 → GitHub 仓库溯源：读取本地已安装包的 package.json.repository，
// 归一化为 owner/repo。不联网，非 GitHub 仓库返回 undefined。
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { packageDir } from './plugin-local-install'

const GITHUB_URL_RE = /github\.com[/:]([^/\s]+)\/([^/\s#?]+)/i
const GITHUB_SHORTHAND_RE = /^github:([\w.-]+)\/([\w.-]+)/i

/** 从 repository 字段（字符串或 { url }）解析 GitHub owner/repo。 */
export function githubRepoFromRepository(
  repository: string | { url?: string } | undefined | null,
): string | undefined {
  const raw = typeof repository === 'string' ? repository : repository?.url
  if (!raw) return undefined
  const shorthand = GITHUB_SHORTHAND_RE.exec(raw)
  if (shorthand) return `${shorthand[1]}/${stripGitSuffix(shorthand[2]!)}`
  const match = GITHUB_URL_RE.exec(raw)
  if (!match) return undefined
  return `${match[1]}/${stripGitSuffix(match[2]!)}`
}

/** 读取本地安装包的 githubRepo；包缺失或字段异常时返回 undefined。 */
export function readGithubRepoFromInstall(
  installPath: string,
  packageName: string,
): string | undefined {
  try {
    const pkgPath = join(packageDir(installPath, packageName), 'package.json')
    const pkg = JSON.parse(readFileSync(pkgPath, 'utf8')) as {
      repository?: string | { url?: string }
    }
    return githubRepoFromRepository(pkg.repository)
  } catch {
    return undefined
  }
}

function stripGitSuffix(repo: string): string {
  return repo.replace(/\.git$/i, '').replace(/\/+$/, '')
}
