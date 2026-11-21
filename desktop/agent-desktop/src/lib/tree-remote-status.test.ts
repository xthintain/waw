import { describe, expect, it } from 'vitest'
import {
  refBranchName,
  remoteBranchRows,
  remoteDigest,
  remoteStatesByBranch,
} from './tree-remote-status'

describe('tree remote status', () => {
  it('maps git refs onto the branch lane', () => {
    const map = remoteStatesByBranch({
      branches: [
        { ref: 'main', state: 'synced' },
        { ref: 'git/feature', state: 'behind' },
      ],
    })
    expect(map.get('main')).toBe('synced')
    expect(map.get('feature')).toBe('behind')
    expect(refBranchName('git/feature')).toBe('feature')
  })

  it('keeps the state that needs attention when a branch has two refs', () => {
    const map = remoteStatesByBranch({
      branches: [
        { ref: 'main', state: 'synced' },
        { ref: 'git/main', state: 'diverged' },
      ],
    })
    expect(map.get('main')).toBe('diverged')
  })

  it('lists only branches that differ, worst first', () => {
    expect(
      remoteBranchRows({
        branches: [
          { ref: 'main', state: 'synced' },
          { ref: 'git/ahead', state: 'ahead' },
          { ref: 'git/behind', state: 'behind' },
          { ref: 'git/local', state: 'local_only' },
        ],
      }),
    ).toEqual([
      { branch: 'behind', state: 'behind' },
      { branch: 'ahead', state: 'ahead' },
      { branch: 'local', state: 'local_only' },
    ])
  })

  it('pulls only when the remote has something new', () => {
    expect(remoteDigest(null)).toEqual({ text: '远端状态未检查', pullable: false })
    expect(remoteDigest({ ahead: 1, localOnly: 0 })).toEqual({
      text: '本地 1 个分支等待上传',
      pullable: false,
    })
    expect(remoteDigest({ synced: 1 })).toEqual({ text: '与远端一致', pullable: false })
    expect(remoteDigest({ behind: 1, diverged: 1, remoteOnly: 1 })).toEqual({
      text: '远端有新内容：1 个快进 · 1 个分叉 · 1 个仅远端',
      pullable: true,
    })
  })
})
