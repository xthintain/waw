import { describe, expect, it } from 'vitest'
import type { DesignNode } from '@waw/shared-types'
import {
  archLandingPointsRaw,
  clauseCount,
  pathTokens,
  sectionEntries,
  tagAtomicityIssue,
  tagSections,
  tagShapeIssue,
} from './tag-rules.js'

const AT = '2026-01-01T00:00:00.000Z'

function leafNode(tag: string, kind: DesignNode['kind'] = 'capability', id = 'c1'): DesignNode {
  return {
    id,
    parentId: null,
    kind,
    title: 'C',
    tag,
    status: 'pending',
    order: 0,
    createdAt: AT,
    updatedAt: AT,
  }
}

function atomicIssue(node: DesignNode, isLeaf = true) {
  return tagAtomicityIssue(node, isLeaf)
}

function validTag(extra: {
  overview?: string
  architecture?: string
  acceptance?: string
}): string {
  return [
    '## 概述',
    extra.overview ?? '交付一件能力。',
    '',
    '## 机制',
    '- 决定：怎么运转。',
    '',
    ...(extra.architecture ? ['## 架构', extra.architecture, ''] : []),
    '## 验收',
    extra.acceptance ?? '单测通过',
  ].join('\n')
}

describe('atomic leaf tag plans', () => {
  it('accepts an atomic leaf and leaves free-text legacy tags alone', () => {
    expect(atomicIssue(leafNode(validTag({})))).toBeNull()
    expect(atomicIssue(leafNode('空值/长度/格式；验收：单测覆盖三种失败'))).toBeNull()
  })

  it('flags multiple acceptance entries with tag_not_atomic', () => {
    const issue = atomicIssue(leafNode(validTag({ acceptance: '- 命令能跑通\n- 单测通过' })))
    expect(issue?.nodeId).toBe('c1')
    expect(issue?.code).toBe('tag_not_atomic')
    expect(issue?.message).toContain('## 验收 有 2 条')
    expect(issue?.message).toContain('拆成多个 capability/description 叶子')
  })

  it('flags more than three architecture landing points and ignores duplicates', () => {
    const ok = leafNode(
      validTag({ architecture: '- `src/a.ts`\n- `src/b.ts`\n- `src/c.ts`\n- `./src/a.ts`' }),
    )
    expect(atomicIssue(ok)).toBeNull()

    const issue = atomicIssue(
      leafNode(
        validTag({ architecture: '- `src/a.ts`\n- `src/b.ts`\n- `src/c.ts`\n- `src/d.ts`' }),
      ),
    )
    expect(issue?.message).toContain('## 架构 列出 4 个落点')
  })

  it('flags a multi-delivery or semicolon-split overview', () => {
    const bullets = atomicIssue(leafNode(validTag({ overview: '- 交付一\n- 交付二' })))
    expect(bullets?.message).toContain('## 概述 有 2 项/子句')

    const clauses = atomicIssue(leafNode(validTag({ overview: '交付一；交付二' })))
    expect(clauses?.message).toContain('## 概述 有 2 项/子句')

    expect(atomicIssue(leafNode(validTag({ overview: '交付一件，包含校验。' })))).toBeNull()
  })

  it('aggregates every reason into one issue per node in tree order', () => {
    const issue = atomicIssue(
      leafNode(
        validTag({
          overview: '- 交付一\n- 交付二',
          architecture: '- `src/a.ts`\n- `src/b.ts`\n- `src/c.ts`\n- `src/d.ts`',
          acceptance: '- 命令能跑通\n- 单测通过',
        }),
      ),
    )
    expect(issue?.message).toContain('## 验收 有 2 条')
    expect(issue?.message).toContain('## 架构 列出 4 个落点')
    expect(issue?.message).toContain('## 概述 有 2 项/子句')
  })

  it('exempts non-leaves, other kinds, and tags with a shape issue', () => {
    expect(atomicIssue(leafNode(validTag({ acceptance: '- 一\n- 二' })), false)).toBeNull()
    expect(atomicIssue(leafNode(validTag({ acceptance: '- 一\n- 二' }), 'feature'))).toBeNull()
    expect(
      atomicIssue(leafNode(validTag({ acceptance: '- 一\n- 二' }), 'description')),
    ).not.toBeNull()

    const shapeBroken = leafNode('## 概述\n- 交付一\n- 交付二\n\n## 机制\n- 决定：说明')
    expect(tagShapeIssue(shapeBroken)?.code).toBe('tag_shape')
    expect(atomicIssue(shapeBroken)).toBeNull()
  })
})

describe('tag heading and list edge cases', () => {
  it('counts only top-level list items; nested items and continuations stay with the parent', () => {
    const body = '- 单测覆盖登录校验：\n  - 空值\n  - 超长'
    expect(sectionEntries(body)).toHaveLength(1)

    const issue = atomicIssue(
      leafNode(validTag({ acceptance: '- 单测覆盖登录校验：\n  - 空值\n  - 超长' })),
    )
    expect(issue).toBeNull()
    expect(sectionEntries('- 一\n- 二')).toHaveLength(2)
  })

  it('strips code blocks, inline code spans and URLs before counting overview clauses', () => {
    expect(clauseCount('修复 `for (;;)` 空转')).toBe(1)
    expect(clauseCount('实现一次 `a; b` 调用')).toBe(1)
    expect(clauseCount('见 https://example.com/a;b')).toBe(1)
    expect(clauseCount('结果：\n```\na; b；c\n```')).toBe(1)
    expect(clauseCount('交付一；交付二')).toBe(2)

    expect(atomicIssue(leafNode(validTag({ overview: '修复 `for (;;)` 空转' })))).toBeNull()
    expect(atomicIssue(leafNode(validTag({ overview: '实现一次 `a; b` 调用' })))).toBeNull()
  })

  it('counts Chinese-numbered items with no space after the enumeration mark', () => {
    const entries = sectionEntries('1、单测通过\n2、界面可见')
    expect(entries).toHaveLength(2)

    const issue = atomicIssue(leafNode(validTag({ acceptance: '1、单测通过\n2、界面可见' })))
    expect(issue?.message).toContain('## 验收 有 2 条')
    expect(sectionEntries('1、单测通过')).toHaveLength(1)
  })

  it('excludes abbreviations, domains, URLs and npm scopes from prose landing points', () => {
    const body = [
      '- e.g. 改这里，i.e. 那里，etc. 其余',
      '- 文档见 https://github.com/acme/repo/blob/main/src/a.ts 与 example.com/docs/index.html',
      '- 依赖 @scope/pkg 与 @scope/other',
      '- 落点 src/a.ts',
    ].join('\n')
    expect([...pathTokens(body)]).toEqual(['src/a.ts'])
    expect([...pathTokens('改 lib/b.ts 与 main.rs')].sort()).toEqual(['lib/b.ts', 'main.rs'])
    expect([...pathTokens('模块 `someModule`')]).toEqual([])
  })

  it('keeps path casing and strips line ranges when asked', () => {
    const tag = [
      '## 概述',
      '交付一件。',
      '',
      '## 机制',
      '- 决定：说明',
      '',
      '## 架构',
      '- `src/components/DesignTreePane.tsx:10-25`',
      '- src/DesignTreePane.tsx',
      '',
      '## 验收',
      '单测通过',
    ].join('\n')
    expect(archLandingPointsRaw(tag)).toEqual([
      'src/DesignTreePane.tsx',
      'src/components/DesignTreePane.tsx',
    ])
  })

  it('ignores `#` inside fenced code blocks when parsing headings and sections', () => {
    const tag = [
      '## 概述',
      '交付一件。',
      '',
      '## 机制',
      '- 决定：说明',
      '',
      '```md',
      '# 验收',
      '单测通过',
      '```',
    ].join('\n')
    const shape = tagShapeIssue(leafNode(tag))
    expect(shape?.code).toBe('tag_shape')
    expect(shape?.message).toContain('验收')
    expect(tagSections(tag).map((section) => section.name)).toEqual(['概述', '机制'])
    expect(atomicIssue(leafNode(tag))).toBeNull()

    const tildeTag = '## 概述\n交付一件。\n~~~\n# 机制\n# 验收\n~~~\n'
    expect(tagShapeIssue(leafNode(tildeTag))?.message).toContain('机制')
  })
})
