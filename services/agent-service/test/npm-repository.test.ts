import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  githubRepoFromRepository,
  readGithubRepoFromInstall,
} from '../src/business/plugin-hub/npm-repository'

describe('npm-repository', () => {
  it('归一化常见 GitHub repository 写法', () => {
    expect(githubRepoFromRepository('https://github.com/acme/pkg')).toBe('acme/pkg')
    expect(githubRepoFromRepository({ url: 'git+https://github.com/acme/pkg.git' })).toBe(
      'acme/pkg',
    )
    expect(githubRepoFromRepository('git://github.com/acme/pkg.git')).toBe('acme/pkg')
    expect(githubRepoFromRepository('git@github.com:acme/pkg.git')).toBe('acme/pkg')
    expect(githubRepoFromRepository('github:acme/pkg')).toBe('acme/pkg')
    expect(githubRepoFromRepository('https://github.com/acme/pkg/tree/main')).toBe('acme/pkg')
  })

  it('非 GitHub / 空值返回 undefined', () => {
    expect(githubRepoFromRepository(undefined)).toBeUndefined()
    expect(githubRepoFromRepository({})).toBeUndefined()
    expect(githubRepoFromRepository('https://gitlab.com/acme/pkg')).toBeUndefined()
  })

  it('从本地安装目录读取 package.json.repository', () => {
    const root = mkdtempSync(join(tmpdir(), 'waw-npm-repo-'))
    const pkgDir = join(root, 'node_modules', '@acme', 'pkg')
    mkdirSync(pkgDir, { recursive: true })
    writeFileSync(
      join(pkgDir, 'package.json'),
      JSON.stringify({
        name: '@acme/pkg',
        repository: { url: 'git+https://github.com/acme/pkg.git' },
      }),
    )
    expect(readGithubRepoFromInstall(root, '@acme/pkg')).toBe('acme/pkg')
    expect(readGithubRepoFromInstall(root, 'missing')).toBeUndefined()
    rmSync(root, { recursive: true, force: true })
  })
})
