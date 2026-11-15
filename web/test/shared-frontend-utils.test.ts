// web / tui / desktop 三处各有一份纯前端工具，目前刻意不抽公共包（desktop 与
// tui 不在根 workspace，抽包会同时改三条构建链）。本测试用字节比较把它们钉住：
// 任何一份被单方面改动都会失败，改的时候要么三份一起改，要么明确收敛到公共包。
//
// 已漂移、只记录不守的：`normalize-markdown.ts`（web / tui / desktop 三份内容不同，
// 见 docs/architecture.md「模块边界与依赖方向」）。
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const REPO = join(dirname(fileURLToPath(import.meta.url)), '..', '..')
const read = (relative: string) => readFileSync(join(REPO, relative))

const IDENTICAL_COPIES: Array<{ file: string; copies: string[] }> = [
  {
    file: 'web/src/lib/slash/parse.ts',
    copies: ['desktop/agent-desktop/src/slash/parse.ts'],
  },
  {
    file: 'web/src/lib/tool-output-sanitize.ts',
    copies: [
      'tui/src/lib/tool-output-sanitize.ts',
      'desktop/agent-desktop/src/lib/tool-output-sanitize.ts',
    ],
  },
]

describe('duplicated frontend utilities', () => {
  for (const { file, copies } of IDENTICAL_COPIES) {
    it(`keeps ${file} byte-identical to its copies`, () => {
      const source = read(file)
      for (const copy of copies) {
        expect(read(copy).equals(source), `${copy} drifted from ${file}`).toBe(true)
      }
    })
  }
})
