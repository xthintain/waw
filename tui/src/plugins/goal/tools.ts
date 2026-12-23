/**
 * The session's thread goal: what the run is for, and where it stands.
 *
 * Split from plan mode because they are two switches: a program can want goals
 * (the `/goal` loop) without plan mode, and the web runtime has the same pair.
 */
import { rustOnlyHandler } from '../../agent/tools/_result.js'
import type { ToolDefinition, ToolHandler } from '../../agent/types.js'
import type { Goal } from './store.js'

export const GOAL_TOOL_NAMES: readonly string[] = [
  'cmd::goal::get',
  'cmd::goal::update',
  'cmd::goal::control',
]

/** The goal changed on disk. The plugin turns this into `goal_updated`. */
export type GoalChange = (goal: Goal | null, sessionId?: string) => void

export function goalTools(
  _workspaceRoot: string,
  _onChange?: GoalChange,
): Array<[ToolDefinition, ToolHandler]> {
  return [
    [
      {
        name: 'cmd::goal::get',
        description: 'Return the active thread goal for this session, if any.',
        inputSchema: { type: 'object', properties: {} },
        usage: '返回当前会话活跃的 thread goal（若有）。',
        source: 'builtin',
        category: 'cmd',
      },
      rustOnlyHandler('cmd::goal::get'),
    ],
    [
      {
        name: 'cmd::goal::update',
        description:
          'Update the thread goal: awaiting_confirm with a clarified objective, or complete after an audit. Cannot pause or clear.',
        inputSchema: {
          type: 'object',
          properties: {
            status: {
              type: 'string',
              enum: ['awaiting_confirm', 'complete'],
              description:
                'awaiting_confirm after clarify; complete after a real completion audit.',
            },
            clarifiedObjective: {
              type: 'string',
              description: 'Required when status is awaiting_confirm.',
            },
            // Desktop extension: desktop has no separate goal-creation path, so a
            // caller may seed the objective on first update. Web has no such field.
            objective: {
              type: 'string',
              description: 'desktop 扩展：首次创建 goal 时的目标描述',
            },
          },
          required: ['status'],
        },
        usage:
          '澄清后标 awaiting_confirm（含 clarifiedObjective）；审计通过后标 complete。不可 pause/clear。',
        source: 'builtin',
        category: 'cmd',
      },
      rustOnlyHandler('cmd::goal::update'),
    ],
    [
      {
        name: 'cmd::goal::control',
        description:
          'User-initiated goal control: pause (stop auto-continuation), resume/activate (enter or re-enter the pursuit loop), clear (remove the goal).',
        inputSchema: {
          type: 'object',
          properties: {
            action: {
              type: 'string',
              enum: ['pause', 'resume', 'activate', 'clear'],
            },
          },
          required: ['action'],
        },
        usage: '用户侧目标控制：pause 暂停续跑 / resume|activate 进入或恢复续跑 / clear 清除目标。',
        source: 'builtin',
        category: 'cmd',
      },
      rustOnlyHandler('cmd::goal::control'),
    ],
  ]
}
