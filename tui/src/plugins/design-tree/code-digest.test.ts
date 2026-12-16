import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { DesignTree } from '@waw/shared-types'
import {
  collectCodeDigests,
  collectFeatureCodeDigest,
  featureDigestOf,
  featureLandingPaths,
  isSafeRelativePath,
  pathExistsInRoot,
  treeCodeDigestOf,
} from './code-digest.js'

const AT = '2026-01-01T00:00:00.000Z'
const roots: string[] = []

afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true })
})

function node(
  id: string,
  parentId: string | null,
  kind: DesignTree['nodes'][number]['kind'],
  title: string,
  tag: string,
): DesignTree['nodes'][number] {
  return {
    id,
    parentId,
    kind,
    title,
    tag,
    status: 'done',
    order: 0,
    createdAt: AT,
    updatedAt: AT,
  }
}

function treeWith(capabilityTags: string[]): DesignTree {
  const nodes: DesignTree['nodes'] = [
    node('m1', null, 'module', '模块', '模块说明'),
    node('f1', 'm1', 'feature', '登录', '登录功能'),
  ]
  capabilityTags.forEach((tag, index) => {
    nodes.push(node(`c${index + 1}`, 'f1', 'capability', `能力${index + 1}`, tag))
  })
  return {
    id: 't1',
    sessionId: 's1',
    title: '项目',
    status: 'active',
    revision: 1,
    nodes,
    createdAt: AT,
    updatedAt: AT,
  }
}

function archTag(paths: string[]): string {
  return [
    '## 概述',
    '一件交付',
    '',
    '## 机制',
    '- 决定：按路径落盘',
    '',
    '## 架构',
    ...paths.map((path) => `- \`${path}\``),
    '',
    '## 验收',
    '单测通过',
  ].join('\n')
}

describe('code digest pure rules', () => {
  it('validates safe relative paths', () => {
    expect(isSafeRelativePath('src/a.ts')).toBe(true)
    expect(isSafeRelativePath('src\\a.ts')).toBe(true)
    expect(isSafeRelativePath('src/./a.ts')).toBe(false)
    expect(isSafeRelativePath('../secret.ts')).toBe(false)
    expect(isSafeRelativePath('src/../../secret.ts')).toBe(false)
    expect(isSafeRelativePath('/etc/passwd')).toBe(false)
    expect(isSafeRelativePath('C:/Windows/win.ini')).toBe(false)
    expect(isSafeRelativePath('')).toBe(false)
  })

  it('collects declared landing points across the feature subtree, sorted and deduped', () => {
    const tree = treeWith([
      archTag(['src/b.ts', './src/A.ts', '../escape.ts', 'src/../../outside.ts']),
      archTag(['src/b.ts']),
    ])
    expect(featureLandingPaths(tree, 'f1')).toEqual(['src/A.ts', 'src/b.ts'])
  })

  it('keeps declared path casing and strips line-range suffixes', () => {
    const tree = treeWith([
      archTag([
        'src/components/DesignTreePane.tsx:10-25',
        'src/DesignTreePane.tsx',
        'src/DesignTreePane.tsx:5',
      ]),
    ])
    expect(featureLandingPaths(tree, 'f1')).toEqual([
      'src/DesignTreePane.tsx',
      'src/components/DesignTreePane.tsx',
    ])
  })

  it('hashes feature entries deterministically and returns undefined when empty', () => {
    expect(featureDigestOf([])).toBeUndefined()
    const a = featureDigestOf([
      { path: 'src/b.ts', fingerprint: 'two' },
      { path: 'src/a.ts', fingerprint: 'one' },
    ])
    const b = featureDigestOf([
      { path: 'src/a.ts', fingerprint: 'one' },
      { path: 'src/b.ts', fingerprint: 'two' },
    ])
    expect(a).toBeDefined()
    expect(a).toBe(b)
    expect(featureDigestOf([{ path: 'src/a.ts', fingerprint: 'changed' }])).not.toBe(a)
  })

  it('folds per-feature digests into one tree digest, independent of key order', () => {
    expect(treeCodeDigestOf({})).toBeUndefined()
    expect(treeCodeDigestOf({ f1: undefined })).toBeUndefined()
    const one = treeCodeDigestOf({ f2: 'b', f1: 'a' })
    const two = treeCodeDigestOf({ f1: 'a', f2: 'b' })
    expect(one).toBeDefined()
    expect(one).toBe(two)
    expect(treeCodeDigestOf({ f1: 'a', f2: 'c' })).not.toBe(one)
  })
})

describe('code digest collection', () => {
  it('hashes existing files, records missing ones, and changes when the code changes', async () => {
    const root = await mkdtemp(join(tmpdir(), 'waw-code-digest-'))
    roots.push(root)
    await mkdir(join(root, 'src'), { recursive: true })
    await writeFile(join(root, 'src', 'a.ts'), 'one')
    const tree = treeWith([archTag(['src/a.ts', 'src/missing.ts'])])
    const first = await collectFeatureCodeDigest(root, tree, 'f1')
    expect(first).toBeDefined()
    expect(await collectFeatureCodeDigest(root, tree, 'f1')).toBe(first)

    await writeFile(join(root, 'src', 'a.ts'), 'two')
    const changed = await collectFeatureCodeDigest(root, tree, 'f1')
    expect(changed).not.toBe(first)

    await writeFile(join(root, 'src', 'missing.ts'), 'now here')
    expect(await collectFeatureCodeDigest(root, tree, 'f1')).not.toBe(changed)
  })

  it('leaves features without landing points undefined and skips escaping paths', async () => {
    const root = await mkdtemp(join(tmpdir(), 'waw-code-digest-'))
    roots.push(root)
    const plain = treeWith([archTag([])])
    expect(await collectFeatureCodeDigest(root, plain, 'f1')).toBeUndefined()
    const escaped = treeWith([archTag(['../outside.ts'])])
    expect(await collectFeatureCodeDigest(root, escaped, 'f1')).toBeUndefined()
    const collected = await collectCodeDigests(root, plain)
    expect(collected.perFeature).toEqual({})
    expect(collected.treeDigest).toBeUndefined()
  })

  it('checks path existence inside the real root and rejects escapes', async () => {
    const root = await mkdtemp(join(tmpdir(), 'waw-code-digest-'))
    roots.push(root)
    await mkdir(join(root, 'src'), { recursive: true })
    await writeFile(join(root, 'src', 'a.ts'), 'one')
    expect(pathExistsInRoot(root, 'src/a.ts')).toBe(true)
    expect(pathExistsInRoot(root, 'src/missing.ts')).toBe(false)
    expect(pathExistsInRoot(root, 'src/./a.ts')).toBe(false)
    expect(pathExistsInRoot(root, '../outside.ts')).toBe(false)
    expect(pathExistsInRoot(root, '/etc/passwd')).toBe(false)
  })

  it.skipIf(process.platform === 'win32')(
    'treats symlinks escaping the root as missing',
    async () => {
      const root = await mkdtemp(join(tmpdir(), 'waw-code-digest-'))
      const outside = await mkdtemp(join(tmpdir(), 'waw-code-digest-outside-'))
      roots.push(root, outside)
      await mkdir(join(root, 'src'), { recursive: true })
      await writeFile(join(outside, 'secret.ts'), 'outside')
      await symlink(join(outside, 'secret.ts'), join(root, 'src', 'link.ts'))
      expect(pathExistsInRoot(root, 'src/link.ts')).toBe(false)
      const tree = treeWith([archTag(['src/link.ts'])])
      expect(await collectFeatureCodeDigest(root, tree, 'f1')).toBe(
        featureDigestOf([{ path: 'src/link.ts', fingerprint: 'missing' }]),
      )
    },
  )

  it('returns per-feature digests and a matching tree digest', async () => {
    const root = await mkdtemp(join(tmpdir(), 'waw-code-digest-'))
    roots.push(root)
    const tree = treeWith([archTag(['src/a.ts'])])
    const collected = await collectCodeDigests(root, tree)
    expect(Object.keys(collected.perFeature)).toEqual(['f1'])
    expect(collected.treeDigest).toBe(treeCodeDigestOf(collected.perFeature))
  })
})
