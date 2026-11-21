import { describe, expect, it } from 'vitest'
import { describeNetdiskProblem, syncProgress } from './netdisk-problem'

describe('describeNetdiskProblem', () => {
  it('splits a wrapped baidu errno into a reason and diagnostic rows', () => {
    const problem = describeNetdiskProblem({
      scope: 'sync',
      error:
        '读取远端项目身份失败：baidu errno -9: http_status=200: request_id=8686457486247661237',
      nowMs: 0,
    })
    expect(problem?.title).toBe('同步失败')
    expect(problem?.reason).toBe('读取远端项目身份失败：远端路径不存在')
    expect(problem?.meta).toEqual([
      { label: '接口', value: '百度接口 · errno -9 · HTTP 200' },
      { label: '请求 ID', value: '8686457486247661237' },
    ])
  })

  it('keeps a local failure serious and sends the internals to the details row', () => {
    const problem = describeNetdiskProblem({
      scope: 'sync',
      diagnostic: {
        stage: 'node_block_upload',
        errorKind: 'local',
        message: 'UploadBlock: unknown block backup-once',
      },
      commitId: 'backup-once',
      nowMs: 0,
    })
    expect(problem?.reason).toBe('本地数据处理失败')
    expect(problem?.meta).toEqual([
      { label: '阶段', value: '上传快照数据' },
      { label: '接口', value: '本地' },
      { label: '详情', value: 'UploadBlock: unknown block backup-once' },
      { label: '快照', value: 'backup-o' },
    ])
  })

  it('turns an aborted host request into a serious sentence', () => {
    const problem = describeNetdiskProblem({ scope: 'status', error: 'Fetch is aborted', nowMs: 0 })
    expect(problem?.title).toBe('读取网盘状态失败')
    expect(problem?.reason).toBe('请求在完成前被中断')
    expect(problem?.meta).toEqual([])
  })

  it('describes a pending upload from its diagnostic', () => {
    const problem = describeNetdiskProblem({
      scope: 'sync',
      diagnostic: {
        stage: 'content_object_upload',
        provider: 'baidu',
        errorKind: 'errno',
        errorCode: '-9',
        httpStatus: 200,
        requestId: 'req-1',
        message: 'file not exist',
      },
      attempt: 2,
      nextRetryMs: 30_000,
      commitId: 'abcdef1234567890',
      nowMs: 10_000,
    })
    expect(problem?.reason).toBe('远端路径不存在')
    expect(problem?.meta).toEqual([
      { label: '阶段', value: '上传文件内容' },
      { label: '接口', value: '百度接口 · errno -9 · HTTP 200' },
      { label: '详情', value: 'file not exist' },
      { label: '请求 ID', value: 'req-1' },
      { label: '快照', value: 'abcdef12' },
      { label: '重试', value: '第 3 次尝试 · 20 秒后' },
    ])
  })

  it('falls back to the provider message when there is no errno', () => {
    const problem = describeNetdiskProblem({
      scope: 'verify',
      diagnostic: { stage: 'sync_upload', message: '远端清单损坏' },
      nowMs: 0,
    })
    expect(problem?.reason).toBe('远端清单损坏')
    expect(problem?.meta).toEqual([
      { label: '阶段', value: '同步快照' },
      { label: '详情', value: '远端清单损坏' },
    ])
  })

  it('returns null without an error or a usable diagnostic', () => {
    expect(describeNetdiskProblem({ scope: 'sync', error: null, nowMs: 0 })).toBeNull()
    expect(describeNetdiskProblem({ scope: 'sync', diagnostic: {}, nowMs: 0 })).toBeNull()
  })
})

describe('syncProgress', () => {
  it('counts what is left against the observed batch', () => {
    expect(syncProgress(2, 2)).toEqual({ done: 0, total: 2, pct: 0 })
    expect(syncProgress(1, 2)).toEqual({ done: 1, total: 2, pct: 50 })
    expect(syncProgress(0, 2)).toEqual({ done: 2, total: 2, pct: 100 })
  })

  it('treats an empty queue as complete', () => {
    expect(syncProgress(0, 0)).toEqual({ done: 0, total: 0, pct: 100 })
  })

  it('never lets the batch be smaller than the queue', () => {
    expect(syncProgress(3, 1)).toEqual({ done: 0, total: 3, pct: 0 })
  })
})
