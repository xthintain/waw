// instructions 文案 formatter：关键段与结构不变量。
import { describe, expect, it } from 'vitest'
import {
  btwExpanded,
  goalInstruction,
  loopScheduleInstruction,
  loopUsageMessage,
  mcpInvokeInstruction,
  pluginInvokeInstruction,
  skillInvokeInstruction,
  workflowUsageMessage,
} from '../src/lib/slash/instructions'

describe('loop 文案', () => {
  it('usage 含示例与频率要求', () => {
    const msg = loopUsageMessage()
    expect(msg).toContain('用法: /loop [间隔] <提示>')
    expect(msg).toContain('/loop 30m 检查部署状态')
    expect(msg).toContain('请说明运行频率')
  })

  it('schedule 指令以 ## 输入 + 原文结尾', () => {
    const ins = loopScheduleInstruction('30m 检查部署状态')
    expect(ins.startsWith('# /loop — 调度周期性提示')).toBe(true)
    expect(ins).toContain('最小 60 秒')
    expect(ins.endsWith('## 输入\n30m 检查部署状态')).toBe(true)
  })
})

describe('goalInstruction', () => {
  it('含原始目标、澄清阶段约束与 awaiting_confirm', () => {
    const ins = goalInstruction('把导出流程自动化')
    expect(ins).toContain('用户原始目标：把导出流程自动化')
    expect(ins).toContain('禁止开始实现')
    expect(ins).toContain('cmd::goal::update')
    expect(ins).toContain('awaiting_confirm')
    expect(ins).toContain('/goal resume')
  })
})

describe('btwExpanded', () => {
  it('带标题与问题正文', () => {
    const ins = btwExpanded('构建过了吗？')
    expect(ins).toContain('# /btw — 旁路提问')
    expect(ins).toContain('简短回答即可')
    expect(ins.endsWith('构建过了吗？')).toBe(true)
  })
})

describe('workflowUsageMessage', () => {
  it('列出全部子命令并声明不支持 pause/resume', () => {
    const msg = workflowUsageMessage()
    for (const sub of ['list', 'status', 'run', 'stop', 'save']) {
      expect(msg).toContain(`/workflow ${sub}`)
    }
    expect(msg).toContain('不支持 pause/resume，取消用 stop')
    expect(msg.trimEnd().endsWith('取消用 stop。')).toBe(true)
  })
})

describe('资源调用指令', () => {
  it('skill：有路径输出路径行，无路径不输出空行', () => {
    const withPath = skillInvokeInstruction('deploy', '/s/deploy.md')
    expect(withPath).toContain('调用 Skill: deploy')
    expect(withPath).toContain('Skill 路径：/s/deploy.md')
    expect(withPath).not.toContain('\n\n\n读取并遵循')
    const noPath = skillInvokeInstruction('deploy')
    expect(noPath).not.toContain('Skill 路径')
    expect(noPath).toContain('读取并遵循该 Skill')
  })

  it('mcp：loaded 决定激活态文案', () => {
    expect(mcpInvokeInstruction('gitlab', true)).toContain('已激活')
    expect(mcpInvokeInstruction('gitlab', false)).toContain('尚未激活')
    expect(mcpInvokeInstruction('gitlab')).toContain('尚未激活')
    expect(mcpInvokeInstruction('gitlab', true)).toContain('load_tools')
  })

  it('plugin：loaded 决定激活态文案', () => {
    expect(pluginInvokeInstruction('jira', true)).toContain('已激活')
    expect(pluginInvokeInstruction('jira', false)).toContain('尚未激活')
    expect(pluginInvokeInstruction('jira', true)).toContain('search_tools → load_tools')
  })
})
