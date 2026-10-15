/** P0：工作流 slash 动作类型占位；执行 API 在 P2 接线。 */

export type WorkflowSlashAction =
  | { action: 'open' }
  | { action: 'list' }
  | { action: 'status'; runId?: string }
  | { action: 'run'; target: string }
  | { action: 'stop'; runId?: string }
  | { action: 'save'; name: string; description: string; promptJson?: string }

export async function runWorkflowSlashAction(
  _action: WorkflowSlashAction,
  _ctx: { sessionId: string | null },
): Promise<string> {
  return '工作流面板尚未接入桌面端（P2）。可用 web 端 /workflow，或稍后再试。'
}
