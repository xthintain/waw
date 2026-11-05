import { describe, expect, it } from 'vitest'
import { parseTaskNotice } from './task-notice'

const SINGLE = [
  '【后台任务完成】task-1750000000-ab12 已结束。',
  '',
  'task-1750000000-ab12（shell）已完成: exitCode=0，耗时 8s',
  '命令：sleep 8; echo done',
  '输出尾部：',
  'done',
  '',
  '完整输出：cmd::task action=output taskId=task-1750000000-ab12；其它任务：cmd::task action=list。',
].join('\n')

describe('parseTaskNotice', () => {
  it('reads a single settlement', () => {
    const notice = parseTaskNotice(SINGLE)
    expect(notice).not.toBeNull()
    expect(notice!.title).toBe('后台任务完成')
    expect(notice!.statuses).toEqual(['done'])
    expect(notice!.taskIds).toEqual(['task-1750000000-ab12'])
    expect(notice!.tone).toBe('ok')
    expect(notice!.details).toContain('命令：sleep 8; echo done')
  })

  it('reads a batch of several tasks', () => {
    const text = [
      '【后台任务】2 个后台任务已结束。',
      '',
      'task-a1（shell）已完成: exitCode=0，耗时 3s',
      '命令：pnpm build',
      '',
      'task-a2（shell）失败: exitCode=1，耗时 2s',
      '命令：pnpm test',
      '',
      '完整输出：cmd::task action=output taskId=task-a1',
    ].join('\n')
    const notice = parseTaskNotice(text)!
    expect(notice.title).toBe('后台任务')
    expect(notice.taskIds.sort()).toEqual(['task-a1', 'task-a2'])
    expect(notice.statuses.sort()).toEqual(['done', 'failed'])
    expect(notice.tone).toBe('err')
  })

  it('leaves ordinary user text alone', () => {
    expect(parseTaskNotice('后台任务完成了吗？')).toBeNull()
    expect(parseTaskNotice('【提醒】记得构建')).toBeNull()
    expect(parseTaskNotice('')).toBeNull()
  })
})
