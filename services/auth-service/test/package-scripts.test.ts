// dev/start 脚本不得使用 POSIX 环境变量前缀（cmd.exe 下会报「'PORT' 不是内部或外部命令」）。
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

describe('package scripts', () => {
  it('dev/start 不含 POSIX 环境变量前缀，端口走 config 默认值', () => {
    const pkg = JSON.parse(readFileSync(join(process.cwd(), 'package.json'), 'utf8')) as {
      scripts: Record<string, string>
    }
    for (const name of ['dev', 'start']) {
      expect(pkg.scripts[name], name).not.toMatch(/(?:^|\s)[A-Za-z_][A-Za-z0-9_]*=/)
    }
  })
})
