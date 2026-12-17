import { describe, expect, it } from 'vitest'
import { TASK_ROUTES } from '@waw/plan-core'
import { buildSystemPrompt, RENDER_HINTS } from './system-prompt.js'
import { annotate } from '../stream/annotate.js'
import { shellTarget } from './shell-target.js'

describe('buildSystemPrompt', () => {
  it('tells the model to write standing preferences and lessons to memory', () => {
    const p = buildSystemPrompt({ workspaceRoot: '/ws' })
    expect(p).toContain('## 记忆（mem::*，必须使用）')
    expect(p).toContain('mem::add_observations')
    expect(p).toContain('用户明确强调')
    expect(p).toContain('不要存密钥')
    expect(p).toContain('mem::delete_observations')
  })

  it('hands waiting to the task mechanism instead of ending with prose', () => {
    // A text-only “继续等待终态” round ends the run; nothing will re-open it.
    // Waiting belongs to a task: start it and get woken, wait inside the tool,
    // or — where background tasks are unavailable — poll inside one shell call.
    const p = buildSystemPrompt({ workspaceRoot: '/ws', desktop: true })
    expect(p).toContain('等待外部结果不是收尾')
    expect(p).toContain('不会触发下一轮')
    expect(p).toContain('cmd::task action=start')
    expect(p).toContain('cmd::task action=wait')
    expect(p).toContain('自动通知并唤醒本会话')
    expect(p).toContain('settled:false')
    expect(p).toContain('sleep')
  })

  it('gives a host without background tasks the waiting rule it can follow', () => {
    // The CLI has no task registry — one process per invocation has nothing to
    // wake — so telling it to detach would be advice it cannot take. It gets the
    // polling form instead, which is the same fallback the desktop rule already
    // gives for remote work.
    const p = buildSystemPrompt({ workspaceRoot: '/ws' })
    expect(p).toContain('等待外部结果不是收尾')
    expect(p).toContain('本机没有后台任务')
    expect(p).toContain('for i in $(seq 1 20)')
    expect(p).not.toContain('cmd::task action=start')
    expect(p).not.toContain('cmd::task action=wait')
  })

  it('says long jobs belong in the background, not behind a big timeout', () => {
    // The observed failure: 1791 shell calls, 2 backgrounded, models passing
    // timeoutMs up to 30 minutes and calling it "giving the build time".
    const p = buildSystemPrompt({ workspaceRoot: '/ws', desktop: true })
    expect(p).toContain('长任务一律挂后台')
    expect(p).toContain('background:true')
    expect(p).toContain('timeoutMs 是前台等待上限')
    expect(p).toContain('不要把 timeoutMs 当成给命令留的时间')
    expect(p).toContain('不要连续 wait')
  })

  it('sends progress to the report pane and visual choices to the gallery', () => {
    const desktop = buildSystemPrompt({ workspaceRoot: '/ws', desktop: true })
    expect(desktop).toContain('ui::report op=open')
    expect(desktop).toContain('右侧「汇报」窗格')
    expect(desktop).toContain('不要用正文刷步骤流水')
    expect(desktop).toContain('ui::present')
    expect(desktop).toContain('不要用正文罗列选项')
    // A host with neither pane nor gallery gets no dangling rules — and that is
    // now a property of the SURFACES, not of the host's name: the discovery rule
    // still applies, because the packs it names are registered in both hosts.
    const cli = buildSystemPrompt({ workspaceRoot: '/ws' })
    expect(cli).not.toContain('ui::report op=open')
    expect(cli).not.toContain('ui::present')
    expect(cli).toContain('tool::search')
  })

  it('gates every tool-naming rule on the surface that owns it', () => {
    // A rule naming a tool the host does not have is an instruction the model
    // cannot carry out; this is the cheapest place to catch a new one.
    const bare = buildSystemPrompt({ workspaceRoot: '/ws' })
    for (const name of ['ui::report', 'ui::present', 'ui::suggest']) {
      expect(bare, name).not.toContain(name)
    }
    // The task-chain router is rendered from plan-core's shared route table and
    // names `cmd::task` as one route's opening move, so a host without a task
    // registry must not be told about it in either form.
    expect(bare).not.toContain('cmd::task')
    const full = buildSystemPrompt({
      workspaceRoot: '/ws',
      surfaces: { report: true, present: true, suggest: true, tasks: true },
    })
    for (const name of ['ui::report', 'ui::present', 'ui::suggest']) {
      expect(full, name).toContain(name)
    }
    expect(full).toContain('cmd::task action=start')
    // Surfaces are independent: a host with a report pane and no gallery must not
    // be told about `ui::present`.
    const partial = buildSystemPrompt({ workspaceRoot: '/ws', surfaces: { report: true } })
    expect(partial).toContain('ui::report')
    expect(partial).not.toContain('ui::present')
    expect(partial).not.toContain('ui::suggest')
  })

  it('never asks the model for a self-reported end marker', () => {
    // Turn completion is the provider's signal (`stop_reason` / `finish_reason`),
    // not a token the model must remember to write.
    for (const desktop of [true, false]) {
      const p = buildSystemPrompt({ workspaceRoot: '/ws', desktop })
      expect(p).not.toContain('本轮结束契约')
      expect(p).not.toContain('$waw')
      expect(p).not.toContain('waw:turn_end')
    }
  })

  it('requires the project conventions and names the global fallback', () => {
    const p = buildSystemPrompt({ workspaceRoot: '/ws' })
    expect(p).toContain('## 项目约定（必须遵守）')
    expect(p).toContain('AGENTS.md / CLAUDE.md')
    expect(p).toContain('~/.claude/CLAUDE.md')
    expect(p).toContain('更深目录 > 项目根 > 全局')
  })

  it('mentions the workspace root and tool rules', () => {
    const p = buildSystemPrompt({ workspaceRoot: 'D:/ws' })
    expect(p).toContain('D:/ws')
    expect(p).toContain('优先推荐用 fs::read_file')
    expect(p).toContain('不禁止使用 shell::exec')
    expect(p).toContain('自动并发执行')
    // The tool list is the request's own `tools[]`; the prompt points at it
    // rather than printing a second copy that goes stale per composition.
    expect(p).toContain('tools[]')
    // Every tool's `usage` reaches the wire appended as 「用法：」; the prompt has
    // to say so, or the model reads it as prose about the tool.
    expect(p).toContain('用法：')
    expect(p).not.toContain('可用工具：')
  })

  // The prompt is the model's only source of truth about what syntax to write, so a
  // prompt that names the wrong shell is worse than one that names none: the model
  // answers in PowerShell on Linux and every command it writes fails.
  it('names the shell actually in force, not a fixed one', () => {
    const pwsh = buildSystemPrompt({ workspaceRoot: 'D:/ws', shell: shellTarget('pwsh') })
    expect(pwsh).toContain('pwsh 7+')
    expect(pwsh).toContain('Get-ChildItem')
    expect(pwsh).toContain('-ErrorAction') // the fail-fast note, pwsh's own semantics

    const bash = buildSystemPrompt({ workspaceRoot: '/ws', shell: shellTarget('bash') })
    expect(bash).toContain('bash')
    expect(bash).toContain('ls -la')
    expect(bash).not.toContain('pwsh')
    expect(bash).not.toContain('Get-ChildItem')
  })

  it('gives the syntax example for the named shell, so the model copies the right one', () => {
    const sh = buildSystemPrompt({ workspaceRoot: '/ws', shell: shellTarget('sh') })
    expect(sh).toContain('grep')
    expect(sh).toContain('set -e')
  })

  it('never tells the in-box PowerShell 5.1 to write pwsh 7+ syntax', () => {
    // D2 introduced a 5.1 target whose `flavor` is still pwsh; the shell rule used
    // to key the version off the flavor, so the same prompt said "powershell 5.1"
    // in one line and "pwsh 7+" in the next.
    const p = buildSystemPrompt({
      workspaceRoot: 'D:/ws',
      shell: shellTarget('powershell', 'win32'),
    })
    expect(p).toContain('powershell 5.1')
    expect(p).not.toContain('pwsh 7+')
    expect(p).toContain('PowerShell 7 专有语法')
    expect(p).toContain('??')
  })

  it('carries the render hints so the model knows the layout it is writing for', () => {
    const p = buildSystemPrompt({ workspaceRoot: 'D:/ws' })
    for (const hint of ['##', '**加粗**', '> [!IMPORTANT]', '---', '标签：值'])
      expect(p).toContain(hint)
    expect(p).toContain('不要输出 Markdown 表格')
  })

  it('requires the body structure: conclusion first, at most two heading levels', () => {
    const p = buildSystemPrompt({ workspaceRoot: '/ws' })
    expect(p).toContain('正文结构')
    expect(p).toContain('结论先行')
    expect(p).toContain('只用两级标题')
    expect(p).toContain('一层列表')
    expect(p).toContain('段落之间空一行')
    expect(p).toContain('不要用 ASCII 箭头画图')
    // Actionable and checkable, not aesthetic: claims carry evidence, risks are
    // never dropped for brevity.
    expect(p).toContain('风险、假设与未验证项单独写')
    // The old prose rules were replaced, not layered over: none may survive.
    expect(p).not.toContain('一段一意')
    expect(p).not.toContain('骨架：')
    // The terminal cannot draw tables, so the contract says so — ONCE. It used to
    // appear in both the render hints and the layout rules, which is two lines of
    // prompt saying one thing.
    expect(p.match(/Markdown 表格/g) ?? []).toHaveLength(1)
  })

  it('injects the configured reply style and a catalogue of the others', () => {
    const concise = buildSystemPrompt({ workspaceRoot: '/ws' })
    expect(concise).toContain('正文版式（当前：简洁）')
    expect(concise).toContain('专业：')
    expect(concise).toContain('可爱：')
    // Naming a style in the turn overrides the configured default.
    expect(concise).toContain('用户本轮明确点名版式')

    const pro = buildSystemPrompt({ workspaceRoot: '/ws', outputStyle: 'professional' })
    expect(pro).toContain('正文版式（当前：专业）')
    expect(pro).toContain('可归档')

    const cute = buildSystemPrompt({ workspaceRoot: '/ws', outputStyle: 'cute' })
    expect(cute).toContain('正文版式（当前：可爱）')
    expect(cute).toContain('表情')

    // Shared invariants survive every style, including the scope: a layout
    // describes the final summary, not text emitted between tool calls.
    for (const p of [concise, pro, cute]) {
      expect(p).toContain('结论先行')
      expect(p).toContain('三要素')
      expect(p).toContain('版式只作用于最终总结')
      expect(p).toContain('版式只管语气与篇幅')
      // Emoji policy is shared: off by default, the cute style is the scoped
      // exception — it used to be duplicated in RENDER_HINTS.
      expect(p).toContain('不用 emoji 做装饰')
      expect(p).toContain('可爱：每节最多一个')
    }
  })

  it('lets the model decide whether a plan is warranted, and names one book per stage', () => {
    const p = buildSystemPrompt({ workspaceRoot: '/ws' })
    expect(p).toContain('cmd::plan::create')
    // Planning is a judgement, not an entrance fee: simple work must be allowed
    // to run without one, and the old unconditional rule must be gone.
    expect(p).toContain('不是每个任务都要计划')
    expect(p).toContain('直接做')
    expect(p).not.toContain('任何目标或修改，先 cmd::plan::create')
    expect(p).toContain('只做 currentTodo')
    expect(p).toContain('waw-stage-locate')
    expect(p).toContain('waw-stage-implement')
    expect(p).toContain('waw-stage-verify')
    // Testing order is named up front: module first, long tests stop on the fix.
    expect(p).toContain('waw-priority-test')
    // Small tasks must be allowed to stay small; the static rule is what makes
    // the weight choice reachable before the model has read any book.
    expect(p).toContain('weight')
    expect(p).toContain('quick')
    expect(p).toContain('waw-plan-frame')
    // Immediate advancement, not a batch at the end of the work.
    expect(p).toContain('立刻 cmd::plan::update_todo')
    // The method must survive a composition with the plan module switched off.
    expect(p).toContain('若本轮没有 cmd::plan::* 工具')
  })

  it('routes the turn to a task chain before the plan method', () => {
    const p = buildSystemPrompt({ workspaceRoot: '/ws' })
    expect(p).toContain('任务链路选择')
    // The router is only useful if it names the book to read; a vague pointer
    // leaves the model to invent the steps.
    for (const id of [
      'waw-playbook-onboard',
      'waw-playbook-diagnose',
      'waw-playbook-deliver',
      'waw-playbook-deep-change',
      'waw-playbook-build-spec',
      'waw-playbook-verify-release',
      'waw-playbook-observe',
      'waw-playbook-orchestrate',
      'waw-playbook-preflight-audit',
    ]) {
      expect(p, id).toContain(id)
    }
    // Router first, method second: choosing the chain is what decides the plan
    // kind/weight the method then executes.
    expect(p.indexOf('任务链路选择')).toBeLessThan(p.indexOf('方法与阶段'))
    // The four common shapes must be reachable without opening a book.
    expect(p).toContain('problem/standard')
    expect(p).toContain('feature/standard')
    expect(p).toContain('quick')
    expect(p).toContain('deep')
    // Rendered from the core table, not maintained beside it: every route row
    // reaches the prompt. A hand-written copy is how the router and
    // `playbookForPlan` came to disagree.
    for (const route of TASK_ROUTES) {
      expect(p, route.id).toContain(route.intent)
      expect(p, route.id).toContain(route.playbook)
    }
  })

  it('points at the plugin and skill entry points without pasting their catalogues', () => {
    const p = buildSystemPrompt({ workspaceRoot: '/ws' })
    expect(p).toContain('tool::search')
    expect(p).toContain('tool::load')
    expect(p).toContain('plugin::help')
    expect(p).toContain('skill::read')
  })

  it('requires reading the matching skill before guessing tool or workflow usage', () => {
    const p = buildSystemPrompt({ workspaceRoot: '/ws' })
    // The three guide books are named together so the model knows which one to open.
    expect(p).toContain('waw-tools')
    expect(p).toContain('waw-workflow')
    expect(p).toContain('waw-plugins')
    // Trigger rule, not a vague pointer: unfamiliar tools, authoring tools/plugins,
    // workflow graphs and skill books all start with skill::read.
    expect(p).toContain('使用不熟悉的工具、创建/修改工具或插件、编排/创建工作流')
    expect(p).toContain('必须先 skill::read')
    expect(p).toContain('禁止在未读相关 Skill/契约前用 shell::exec 或翻项目源码')
    // Workflow tools are on-demand and their guide is reachable from the stage rules.
    expect(p).toContain('workflow::* 默认按需')
    expect(p).toContain('tool::search')
  })

  it('requires the three-part end note and forbids mid-run body text', () => {
    const p = buildSystemPrompt({ workspaceRoot: '/ws' })
    expect(p).toContain('对话输出规范')
    expect(p).toContain('用户要求')
    expect(p).toContain('干了什么')
    expect(p).toContain('对话总结')
    // One assistant message is either tools-only or the final summary, never
    // both — the rule a live "status report" between tool calls violates.
    expect(p).toContain('只含 tool call、不含正文')
    expect(p).toContain('最终总结、不含 tool call')
    expect(p).toContain('不得两者同时出现')
    // Findings count as mid-run narration too: discovering the root cause is
    // not a license to start reporting before the work is done.
    expect(p).toContain('刚发现的根因')
    expect(p).toContain('下文「正文结构」「正文版式」只作用于这一段')
    // A claim without a command/file:line/log is a hypothesis, and must be
    // labelled as such rather than smoothed into the summary.
    expect(p).toContain('结论要能核对')
    expect(p).toContain('「未验证」')
    expect(p).toContain('改动文件清单由系统')
  })
})

/**
 * Contract test: every syntax the prompt teaches must actually render. If
 * `annotate.ts` drops a form (or the prompt advertises a new one), these fail —
 * which is the only thing keeping prompt and renderer from drifting apart.
 */
describe('render hints ↔ annotate contract', () => {
  it('promises only callout kinds the renderer implements', () => {
    const kinds = [...RENDER_HINTS.join('\n').matchAll(/> \[!(\w+)\]/g)].map((m) => m[1]!)
    expect(kinds.length).toBeGreaterThanOrEqual(5)
    for (const k of kinds) {
      const l = annotate(`> [!${k}]\n> 正文`)
      expect(l[0]!.segs[0]!.text.startsWith('┏━')).toBe(true)
      expect(l.some((x) => x.prefix === '┃ ')).toBe(true)
    }
  })

  it('promises structures the renderer produces', () => {
    expect(annotate('## 小节')[0]!.prefix).toBe('│ ')
    expect(annotate('### 细项')[0]!.segs[0]!.tone).toBe('heading')
    expect(annotate('---')[0]!.segs[0]!.tone).toBe('rule')
    expect(annotate('根因：x\n影响：y')[0]!.prefixTone).toBe('dim')
    const emph = annotate('改 **这一个键** 即可')[0]!
    expect(emph.segs.some((s) => s.tone === 'hl')).toBe(true)
    expect(annotate('- 一项')[0]!.prefix).toBe('- ')
    expect(annotate('1. 第一步')[0]!.prefix).toBe('1. ')
    expect(annotate('见 `endpoint.ts`')[0]!.segs.some((s) => s.tone === 'code')).toBe(true)
  })

  it('promises a code fence the renderer actually highlights', () => {
    // The prompt must name the languages the highlighter speaks, or the model
    // writes a tag the renderer silently leaves plain.
    const text = RENDER_HINTS.join('\n')
    expect(text).toContain('```')
    for (const hint of ['python', 'ts', 'go', 'rust', 'java']) {
      expect(text.toLowerCase(), `prompt names ${hint}`).toContain(hint)
    }

    // …and every language the prompt advertises really is highlighted.
    const advertised = [...RENDER_HINTS.join('\n').matchAll(/`?(\w+)`?\/\w+/g)].map((m) => m[1]!)
    for (const lang of advertised) {
      if (!['python', 'ts', 'js', 'go', 'rust', 'java'].includes(lang)) continue
      const code = annotate(`\`\`\`${lang}\nimport x\n\`\`\``)
      expect(
        code.some((l) => l.segs.some((s) => s.tone === 'kw')),
        `${lang} highlights`,
      ).toBe(true)
    }
  })

  it('keeps the anti-clutter limits in the prompt text', () => {
    const text = RENDER_HINTS.join('\n')
    // The limits are what stop the decoration from burying the answer.
    expect(text).toContain('一次回答最多一个提醒块')
    expect(text).toContain('一次最多一根')
    // Structure/emoji limits live in BODY_LAYOUT_RULES and the style layer;
    // keeping a second copy here was the duplication this test used to pin.
    expect(text).toContain('工具行图标由界面按工具类别自动生成')
  })
})
