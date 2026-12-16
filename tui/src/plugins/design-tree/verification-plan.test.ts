import { describe, expect, it } from 'vitest'
import type { DesignTree, DesignVerifiedFeature } from '@waw/shared-types'
import { featureFingerprint } from './tree.js'
import { dirtyFeatures, mergeOutcomeFeatures } from './verification-plan.js'

const AT = '2026-01-01T00:00:00.000Z'

function tree(): DesignTree {
  const node = (
    id: string,
    parentId: string | null,
    kind: DesignTree['nodes'][number]['kind'],
    title: string,
  ) => ({
    id,
    parentId,
    kind,
    title,
    tag: title,
    status: 'done' as const,
    order: 0,
    createdAt: AT,
    updatedAt: AT,
  })
  return {
    id: 't1',
    sessionId: 's1',
    title: '项目',
    status: 'active',
    revision: 1,
    createdAt: AT,
    updatedAt: AT,
    nodes: [
      node('m1', null, 'module', '模块'),
      node('f1', 'm1', 'feature', '登录'),
      node('c1', 'f1', 'capability', '校验'),
      node('f2', 'm1', 'feature', '退出'),
      node('c2', 'f2', 'capability', '清理'),
    ],
  }
}

function record(t: DesignTree, id: string, ok = true, codeDigest?: string): DesignVerifiedFeature {
  return {
    fingerprint: featureFingerprint(t, id),
    ok,
    checkedAt: AT,
    ...(codeDigest !== undefined ? { codeDigest } : {}),
  }
}

describe('dirtyFeatures', () => {
  it('carries unchanged passes and re-runs changed, failed, or new features', () => {
    const base = tree()
    const carried = { f1: record(base, 'f1') }
    expect(
      dirtyFeatures(
        base,
        base.nodes.filter((n) => n.kind === 'feature'),
        carried,
      ),
    ).toEqual([expect.objectContaining({ id: 'f2' })])

    const failed = { ...carried, f1: record(base, 'f1', false) }
    expect(
      dirtyFeatures(
        base,
        base.nodes.filter((n) => n.kind === 'feature'),
        failed,
      ).map((n) => n.id),
    ).toEqual(['f1', 'f2'])

    const changed: DesignTree = {
      ...base,
      nodes: base.nodes.map((node) => (node.id === 'c1' ? { ...node, tag: '校验 / 长度' } : node)),
    }
    expect(
      dirtyFeatures(
        changed,
        changed.nodes.filter((n) => n.kind === 'feature'),
        {
          ...carried,
          f2: record(base, 'f2'),
        },
      ).map((n) => n.id),
    ).toEqual(['f1'])
  })

  it('re-checks everything when asked for a full run', () => {
    const base = tree()
    const carried = { f1: record(base, 'f1'), f2: record(base, 'f2') }
    const features = base.nodes.filter((node) => node.kind === 'feature')
    expect(dirtyFeatures(base, features, carried)).toEqual([])
    expect(dirtyFeatures(base, features, carried, { full: true })).toEqual(features)
  })

  it('marks a feature dirty when its landing-point code digest changed or was never recorded', () => {
    const base = tree()
    const features = base.nodes.filter((node) => node.kind === 'feature')
    const carried = {
      f1: record(base, 'f1', true, 'digest-a'),
      f2: record(base, 'f2', true, 'digest-b'),
    }
    expect(
      dirtyFeatures(base, features, carried, { codeDigests: { f1: 'digest-a' } }).map((n) => n.id),
    ).toEqual(['f2'])
    expect(
      dirtyFeatures(base, features, carried, {
        codeDigests: { f1: 'digest-x', f2: 'digest-b' },
      }).map((n) => n.id),
    ).toEqual(['f1'])
    // An old record with no digest becomes dirty once a digest exists (even if
    // the digest matches nothing); with no digest on both sides it stays clean.
    const oldRecord = { f1: record(base, 'f1'), f2: record(base, 'f2') }
    expect(dirtyFeatures(base, features, oldRecord, { codeDigests: {} })).toEqual([])
    expect(
      dirtyFeatures(base, features, oldRecord, { codeDigests: { f1: 'digest-a' } }).map(
        (n) => n.id,
      ),
    ).toEqual(['f1'])
    // Omitting `codeDigests` keeps the legacy behaviour (only fingerprint/verdict).
    expect(dirtyFeatures(base, features, carried)).toEqual([])
  })
})

describe('mergeOutcomeFeatures', () => {
  it('keeps a passing carried record for a verifier that reports a flat verdict', () => {
    const base = tree()
    const features = base.nodes.filter((node) => node.kind === 'feature')
    const merged = mergeOutcomeFeatures(
      base,
      features,
      { ok: true, issues: [] },
      { f1: record(base, 'f1') },
      AT,
    )
    expect(merged.f1).toMatchObject({ ok: true, fingerprint: featureFingerprint(base, 'f1') })
    expect(merged.f2).toMatchObject({ ok: true })
  })

  it('fails closed on a flat failure, attaching issues to the owning feature', () => {
    const base = tree()
    const features = base.nodes.filter((node) => node.kind === 'feature')
    const merged = mergeOutcomeFeatures(
      base,
      features,
      { ok: false, issues: [{ nodeId: 'c2', code: 'not_implemented', message: '没有清理' }] },
      {},
      AT,
    )
    // A verifier that cannot say which feature failed costs a re-check of all.
    expect(merged.f1?.ok).toBe(false)
    expect(merged.f2?.ok).toBe(false)
    expect(merged.f2?.issues?.[0]?.nodeId).toBe('c2')
  })
})
