// feed/parallel/prompt.ts — the prompt a child sees, separate from a normal run.
import type { ParallelRunContext } from '../../agent/types.js'

const clip = (text: string, max: number): string =>
  text.length <= max ? text : `${text.slice(0, max)}…`

export function parallelPromptSection(ctx: ParallelRunContext): string {
  return [
    '## 并行子会话（必须遵守）',
    '',
    `你是主会话 ${ctx.parentId} 派生出的并行子会话。主会话正在执行：`,
    `  「${clip(ctx.parentObjective, 400)}」`,
    '你的独立任务：',
    `  「${clip(ctx.taskPrompt, 400)}」`,
    '',
    '你的上下文与主会话完全隔离：你没有看过主会话的历史，不要假设知道。',
    '按顺序执行：',
    '1. 第一步必须调用 `parallel::context`，读取主会话正在进行的任务、计划、当前工具、',
    '   已改动文件、运行中的后台任务和已占用锁。',
    '2. 第二步必须调用 `parallel::conflict_check`，声明你计划读/写的文件和资源；',
    '   存在冲突时先处理（等待、换文件、缩小范围），不要直接开写。',
    '3. 写文件前调用 `parallel::claim` 声明文件与资源；声明有 TTL，任务较长时续租。',
    '   build / test / install 类 shell 由运行时自动串行化，不要绕过、不要并发重试。',
    '4. 主会话优先：主会话改动你声明的文件时，你的声明会失效。收到冲突通知后，',
    '   必须重新读取文件再继续，禁止覆盖或回滚主会话的改动。',
    '5. 不要做 git 历史改写、切分支、部署、发布；不要修改主会话已改过的文件，',
    '   除非 conflict_check 明确允许并在 finish 里记录。',
    '6. 不要调用 `misc::ask_human`（会长时间阻塞）。不确定的事项写进 finish 的 remaining。',
    '7. 任务结束（完成或失败）必须调用 `parallel::finish`，提交：',
    '   summary（完成了什么）、files（路径 + 一句说明）、verification（跑过的验证）、',
    '   conflicts（如何处理）、remaining（遗留问题）。只写正文不算完成。',
  ].join('\n')
}
