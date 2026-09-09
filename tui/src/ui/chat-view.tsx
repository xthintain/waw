// 聊天主视图（全屏 alt-screen）：顶栏 + 视口（历史折行窗口）+ 钉固区（流式尾巴/运行工具/HITL/输入/状态栏）。
// 帧高恒等式见 layout.frameLayout：总高恒 == rows（Ink 满屏帧路径，Windows 兼容）。
// 键位（用户确认）：Esc 中断；Ctrl+C 运行中=中断、空闲双击退出；Ctrl+D 退出；
// Ctrl+O 展开最近工具输出；↑/↓（滚轮经 alternate scroll 转方向键）与 PgUp/PgDn 回看历史
//（scrollOffset 0 = 跟随最新）。滚轮 1007 模式不占用鼠标——终端原生拖选复制直接可用。
// 输入行 useCursor 把真实终端光标钉到插入点（IME 候选框锚定）。
import { Box, Text, useApp, useCursor, useInput, useWindowSize } from 'ink'
import { useEffect, useMemo, useRef, useState } from 'react'
import { SHELL_HITL_APPROVE, SHELL_HITL_DENY } from '@waw/shared-types'
import { useChatStore } from '../state/chat-store.js'
import { sourceLabel, type ActiveHitl } from '../state/blocks.js'
import { routeHubKey } from '../state/hub-panel.js'
import { matchSlashCommands, slashCycle, slashHintLine } from '../state/commands.js'
import { controller } from '../runtime.js'
import { COLOR, SYMBOL } from '../theme.js'
import {
  buildRuler,
  frameLayout,
  hitlFrameLines,
  RULER_WIDTH,
  slashHintFrameLines,
  TOPBAR_LINES,
} from './layout.js'
import { HubPanel } from './hub-panel.js'
import {
  blockLineCount,
  buildViewportLines,
  clipLine,
  clipLineTail,
  lineWidth,
  sliceViewport,
  sliceWindowTop,
  wrapLines,
  wrapPlainText,
  type ExchangeRange,
  type Line,
} from './viewport-lines.js'
import { LineView } from './line-view.js'
import { HitlPrompt } from './hitl-prompt.js'
import { RunningToolRow } from './tool-call-block.js'
import { TopBar } from './top-bar.js'
import { StatusBar } from './status-bar.js'
import { useLineInput } from './text-input.js'

/** Ctrl+C 双击退出窗口 */
const DOUBLE_CTRL_C_MS = 800
/** ↑/↓（滚轮一格）滚动行数 */
const ARROW_SCROLL_LINES = 3
/** 交换展开懒加载：一次增载页数（用户设定「十几页」，定 12） */
const EXCHANGE_CHUNK_PAGES = 12

/** 视口顶行最近的交换：覆盖者为 0 距离，否则取区间端点最小距离 */
function nearestExchangeHead(ranges: Map<string, ExchangeRange>, top: number): string | null {
  let best: string | null = null
  let bestDist = Infinity
  for (const [head, r] of ranges) {
    const dist = top >= r.start && top < r.end ? 0 : top < r.start ? r.start - top : top - r.end
    if (dist < bestDist) {
      best = head
      bestDist = dist
    }
  }
  return best
}

export function ChatView() {
  const { exit } = useApp()
  const size = useWindowSize()
  // 非 TTY（测试/尺寸事件未到）时兜底，保证帧数学不产生 NaN
  const rows = size.rows ?? 24
  const columns = size.columns ?? 80
  const [input, setInput] = useState('')
  const [exitHint, setExitHint] = useState(false)
  const [hitlExplain, setHitlExplain] = useState(false)
  const lastCtrlC = useRef(0)

  const finalized = useChatStore((s) => s.finalized)
  const thinkingText = useChatStore((s) => s.thinkingText)
  const agentText = useChatStore((s) => s.agentText)
  const activeTool = useChatStore((s) => s.activeTool)
  const activeHitl = useChatStore((s) => s.activeHitl)
  const busy = useChatStore((s) => s.busy)
  const scrollOffset = useChatStore((s) => s.scrollOffset)
  const pinnedUserId = useChatStore((s) => s.pinnedUserId)
  const exchangeView = useChatStore((s) => s.exchangeView)
  const exchangeSummaries = useChatStore((s) => s.exchangeSummaries)
  const hubOpen = useChatStore((s) => s.hubOpen)
  const hubMode = useChatStore((s) => s.hubMode)
  const hubDraft = useChatStore((s) => s.hubDraft)
  const hubEntries = useChatStore((s) => s.hubEntries)
  const hubSelection = useChatStore((s) => s.hubSelection)

  useEffect(() => {
    void controller.bootstrap()
  }, [])

  const hitl = activeHitl
  const approval = hitl != null && hitl.kind !== 'prompt' && hitl.kind !== 'present'
  // E=deny+explain 子态：仅 shell_approval 支持（plan/workspace 维持现有键）；换 HITL 即复位
  const inExplain = hitl != null && hitl.kind === 'shell_approval' && hitlExplain

  useEffect(() => setHitlExplain(false), [hitl?.callId])

  // — slash 候选层（输入 / 浮现 1 行；Tab 循环；Enter=执行现状不变） ————————————
  const [slashSel, setSlashSel] = useState(0)
  const slashCandidates = useMemo(() => matchSlashCommands(input), [input])
  // 触发态：普通输入且 input 以 / 开头；hub（面板/表单）与任何 HITL（审批卡/提问是焦点）让位
  const slashHint = input.startsWith('/') && !hubOpen && hitl == null && !inExplain
  const slashActive = slashCandidates.length > 0 && slashHint
  // 输入变化（候选集随之变化）→ 选中回首位；Tab 只改 sel 不改 input
  useEffect(() => setSlashSel(0), [input])

  // HITL 消失（审批完成/中断）时清 explain 态残留输入，避免后续输入行预置旧文本
  const prevHitl = useRef<ActiveHitl | null>(hitl)
  useEffect(() => {
    if (prevHitl.current != null && hitl == null) setInput('')
    prevHitl.current = hitl
  }, [hitl])

  // — 帧预算（layout.frameLayout 是唯一事实源；尾巴不足额时空行补齐，帧高恒定） ———
  const hitlContentW = Math.max(2, columns - 4) // 弹层内容宽：边框 2 + padding 2
  const hitlPromptLines = useMemo(
    () => (hitl ? wrapPlainText(hitl.prompt, hitlContentW) : []),
    [hitl, hitlContentW],
  )
  const hitlLines = hitl
    ? hitlFrameLines(hitlPromptLines.length, {
        source: sourceLabel(hitl.kind) != null,
        // 与 hitl-prompt 渲染判据同源（truthiness）：空串不算有行
        command: Boolean(hitl.command),
        rule: Boolean(hitl.matchedRule),
      })
    : 0
  const streaming = Boolean(thinkingText || agentText)

  // — 视口：块列表 → 交换三态物化（viewport-lines 缓存）→ 置顶/滚动窗口切片 ——————
  // 内容宽度让出右侧标尺列（RULER_WIDTH），标尺随视口行渲染
  const contentW = Math.max(2, columns - RULER_WIDTH)
  const build = useMemo(
    () => buildViewportLines(finalized, contentW, exchangeView, exchangeSummaries),
    [finalized, contentW, exchangeView, exchangeSummaries],
  )
  const allLines = build.lines
  // 置顶锚定：run 进行中问题块钉视口顶（实况全量渲染；runFinished 折叠存根并解钉）
  const pinnedBlock =
    pinnedUserId != null ? finalized.find((b) => b.id === pinnedUserId) : undefined
  const pinnedLines = pinnedBlock ? blockLineCount(pinnedBlock, contentW) : 0
  const pinnedStart = pinnedBlock ? build.ranges.get(pinnedBlock.id)?.start : undefined

  const budget = frameLayout(rows, {
    hintLines: exitHint ? 1 : 0,
    toolActive: activeTool != null,
    hitlLines,
    streaming,
    pinnedLines,
    hubOpen,
    slashHint,
  })

  // 面板 = 切换式覆盖层：hubOpen 且无任何 HITL（审批/提问/展示）时面板替换视口行
  const showPanel = hubOpen && hitl == null
  // 空态引导（P-C 界面密度）：全新会话（无历史、无运行、无 HITL、无面板）视口首行
  // 单行提示——从视口预算内出（替换首行），不占额外行，帧高恒等式不变。
  const emptyGuide = allLines.length === 0 && !streaming && !busy && hitl == null && !showPanel
  const guideLine: Line = clipLine(
    [
      {
        text: 'type a message to start — /tools /resume /help',
        color: COLOR.ghostFaint,
        dim: true,
      },
    ],
    contentW,
  )

  // 置顶期 offset 语义 = 锚点之上回看行数（钳到锚点）；常规期 = 距底部行数
  const maxOffset =
    pinnedStart != null ? pinnedStart : Math.max(0, allLines.length - budget.viewportH)
  // 视口顶绝对行号（置顶窗/底锚窗共用；标尺与 Ctrl+E 复用）
  const viewTop =
    pinnedStart != null
      ? Math.max(0, pinnedStart - Math.min(scrollOffset, pinnedStart))
      : Math.max(0, allLines.length - scrollOffset - budget.viewportH)
  const visible = useMemo(() => {
    if (showPanel) return []
    if (pinnedStart != null) {
      return sliceWindowTop(allLines, viewTop, budget.viewportH)
    }
    return sliceViewport(allLines, scrollOffset, budget.viewportH)
  }, [allLines, pinnedStart, viewTop, scrollOffset, budget.viewportH, showPanel])

  // 右侧标尺（minimap）：每段交换一行标记，翻页出屏仍可见；可滚动时示出窗位
  const ruler = useMemo(
    () =>
      buildRuler({
        height: Math.max(1, budget.viewportH),
        total: allLines.length,
        top: viewTop,
        exchanges: Array.from(build.ranges, ([head, r]) => ({
          line: r.start,
          live: head === pinnedUserId,
        })),
      }),
    [budget.viewportH, allLines.length, viewTop, build, pinnedUserId],
  )
  const blankRuler = ' '.repeat(RULER_WIDTH)

  // 懒加载：视口顶触达展开交换的 ⋯ 标记行（range 且 hidden>0）→ 增载 12 页；
  // 标记上移出视口即停。底锚偏移下增载内容插在视口之上，加载时画面不跳。
  useEffect(() => {
    if (pinnedStart != null) return // 实况置顶不参与懒加载
    const bottom = allLines.length - scrollOffset
    const top = Math.max(0, bottom - budget.viewportH)
    for (const [head, range] of build.ranges) {
      const loaded = exchangeView[head] ?? 0
      if (loaded > 0 && range.hidden > 0 && range.start >= top && range.start <= bottom) {
        useChatStore
          .getState()
          .loadMoreExchange(head, EXCHANGE_CHUNK_PAGES * Math.max(1, budget.viewportH))
        return // 一帧一档，余量由下一帧级联
      }
    }
  }, [allLines, scrollOffset, budget.viewportH, build, exchangeView, pinnedStart])

  const thinkingTail = thinkingText
    ? agentText
      ? Math.floor(budget.tailMax / 2)
      : budget.tailMax
    : 0
  const agentTail = agentText ? (thinkingText ? Math.ceil(budget.tailMax / 2) : budget.tailMax) : 0
  const thinkingTailLines = useMemo(() => {
    if (!thinkingText || thinkingTail === 0) return []
    return wrapLines(
      [[{ text: `✻ ${thinkingText}`, color: COLOR.thinking, dim: true }]],
      columns,
    ).slice(-thinkingTail)
  }, [thinkingText, thinkingTail, columns])
  const agentTailLines = useMemo(() => {
    if (!agentText || agentTail === 0) return []
    return wrapLines([[{ text: agentText }]], columns).slice(-agentTail)
  }, [agentText, agentTail, columns])
  // 尾巴区实际内容不足预算 → 空行补齐（否则帧高塌缩退回底锚）
  const tailPad = Math.max(0, budget.tailMax - thinkingTailLines.length - agentTailLines.length)

  // 滚动上限随折行/resize 变化，经 ref 喂事件闭包
  const viewportRef = useRef({ maxOffset })
  viewportRef.current = { maxOffset }

  useInput((ch, key) => {
    // Ctrl 组合（中断/退出/展开工具输出/交换切换）任何态可用，面板期也不吞
    if (key.ctrl) {
      if (ch === 'c') {
        if (useChatStore.getState().busy) {
          controller.interrupt()
          return
        }
        const now = Date.now()
        if (now - lastCtrlC.current < DOUBLE_CTRL_C_MS) {
          exit()
          return
        }
        lastCtrlC.current = now
        setExitHint(true)
        setTimeout(() => setExitHint(false), 2_000)
        return
      }
      if (ch === 'd') {
        exit()
        return
      }
      if (ch === 'o') {
        useChatStore.getState().expandLastToolOutput()
        return
      }
      if (ch === 'e') {
        // 折叠/展开目标交换：视口顶最近的交换；展开首屏 = 一页（自尾部物化）
        const target = nearestExchangeHead(build.ranges, viewTop)
        if (target) {
          useChatStore.getState().toggleExchange(target, Math.max(1, budget.viewportH))
        }
        return
      }
      return
    }
    // 库存面板键位路由（hubOpen 且无 HITL；任何 HITL 激活时面板键失效——
    // y/n/e 审批键优先，prompt 类 HITL 交还输入行回答）
    const hubState = useChatStore.getState()
    if (hubState.hubOpen && hitl == null) {
      const action = routeHubKey(key, ch, {
        mode: hubState.hubMode,
        selection: hubState.hubSelection,
        entries: hubState.hubEntries,
      })
      if (action) void controller.hubAction(action)
      return
    }
    if (key.escape) {
      // E=deny+explain 子态：Esc 取消回审批面（保留审批卡），不中断运行
      if (inExplain) {
        setHitlExplain(false)
        setInput('')
        return
      }
      if (useChatStore.getState().busy) controller.interrupt()
      return
    }
    if (key.upArrow || key.downArrow) {
      const delta = (key.upArrow ? 1 : -1) * ARROW_SCROLL_LINES
      useChatStore.getState().scrollViewport(delta, viewportRef.current.maxOffset)
      return
    }
    if (key.pageUp || key.pageDown) {
      const page = Math.max(1, budget.viewportH)
      const delta = (key.pageUp ? 1 : -1) * page
      useChatStore.getState().scrollViewport(delta, viewportRef.current.maxOffset)
      return
    }
    // Tab 循环 slash 候选（只读高亮层；Enter=执行现状不变——Tab 是唯一补全交互）
    if (key.tab && slashActive) {
      setSlashSel((s) => (s + slashCycle(1, slashCandidates.length)) % slashCandidates.length)
      return
    }
    if (key.return) {
      if (hitl == null) {
        if (input.trim()) {
          void controller.send(input)
          setInput('')
        }
        return
      }
      if (!approval) {
        if (input.trim()) {
          controller.respondHitl(input)
          setInput('')
        }
        return
      }
      if (inExplain) {
        // deny+explain 提交：文本作为拒绝原因回喂模型；空输入回退标准 deny
        const reason = input.trim()
        controller.respondHitl(reason ? `deny: ${reason}` : SHELL_HITL_DENY)
        setInput('')
        setHitlExplain(false)
        return
      }
      // 审批类只认 y/n（shell 另有 E），Enter 不作为
      return
    }
    if (approval && !key.meta && !inExplain) {
      const lower = ch.toLowerCase()
      if (hitl?.kind === 'shell_approval' && lower === 'e') {
        // E=deny+explain：输入行预填 deny: 前缀，输入原因后 Enter 提交
        setInput('')
        setHitlExplain(true)
        return
      }
      if (lower === 'y' || lower === 'n') {
        controller.respondHitl(lower === 'y' ? SHELL_HITL_APPROVE : SHELL_HITL_DENY)
      }
    }
  })

  // 表单模式（c/i）：输入行复用 useLineInput，值写 hubDraft；Enter 由 hub 路由提交
  const hubForm = hubOpen && hitl == null && hubMode !== 'browse'
  useLineInput(
    hubForm ? hubDraft : input,
    (text) => {
      if (hubForm) useChatStore.getState().hubSetDraft(text)
      else setInput(text)
    },
    (inExplain || !approval) && !(hubOpen && hitl == null && hubMode === 'browse'),
  )

  // — 输入行显示 + 真实终端光标定位（useCursor 语义：x/y 0-based 自输出顶部） ——————
  const { setCursorPosition } = useCursor()
  const hubSelected = hubEntries[hubSelection]
  const hubPrompt = hubForm
    ? hubMode === 'configure'
      ? `configure ${hubSelected?.kind === 'plugin' ? hubSelected.name : 'plugin'}> `
      : 'import (paste .mcp.json)> '
    : null
  const denyPrompt = 'deny: '
  const promptWidth = hubPrompt
    ? lineWidth([{ text: hubPrompt }])
    : inExplain
      ? lineWidth([{ text: denyPrompt }])
      : 2
  const inputText = hubPrompt ? hubDraft : input
  const inputTextBudget = Math.max(1, columns - promptWidth)
  const clippedInput = clipLineTail([{ text: inputText }], inputTextBudget)
  const inputLine: Line = hubPrompt
    ? [{ text: hubPrompt, color: COLOR.accent }, ...clippedInput]
    : inExplain
      ? [{ text: denyPrompt, color: COLOR.ghostFaint }, ...clippedInput]
      : [{ text: `${SYMBOL.user} `, color: COLOR.accent }, ...clippedInput]
  const approvalLine: Line = [
    { text: `${SYMBOL.user} `, color: COLOR.accent },
    {
      text:
        hitl?.kind === 'shell_approval'
          ? '(awaiting approval: Y approve / n deny / E deny+explain)'
          : '(awaiting approval: Y approve / n deny)',
      dim: true,
    },
  ]
  const inputRowY =
    TOPBAR_LINES +
    budget.viewportH +
    tailPad +
    thinkingTailLines.length +
    agentTailLines.length +
    (activeTool ? 1 : 0) +
    slashHintFrameLines(slashHint) +
    hitlLines
  // 光标目标：由 Ink useCursor 写入——序列与帧同写（节流帧原子，无「帧后再写」竞争）。
  // 坐标 1-based（自输出顶部）：y = 输入行行号（帧末行减上移量由 Ink 换算），x = 插入点列。
  // 依赖 patches/ink@7.1.1.patch：win32 满屏 clear path 已补变化门控——否则节流
  // trailing 帧（无新提交）重写整帧并消费 cursorDirty，log.sync 走隐藏分支写出 ?25l，
  // 光标被末帧清掉（chat-view.cursor.test.ts 回归）。
  // 审批态隐藏光标（沿用现状：审批时输入行换等待提示）。
  const cursorTarget =
    approval && !inExplain
      ? undefined
      : { x: promptWidth + lineWidth(clippedInput), y: inputRowY + 1 }
  setCursorPosition(cursorTarget)

  return (
    <Box flexDirection="column">
      <TopBar />
      {showPanel ? (
        <HubPanel height={budget.viewportH} />
      ) : emptyGuide ? (
        <>
          <LineView line={guideLine} />
          {Array.from({ length: Math.max(0, budget.viewportH - 1) }, (_, i) => (
            <Text key={`g${i}`}> </Text>
          ))}
        </>
      ) : (
        visible.map((line, i) => (
          <LineView
            key={`v${i}`}
            line={[
              ...line,
              {
                text: ruler[i] ?? blankRuler,
                color: COLOR.ghostFaint,
                dim: true,
              },
            ]}
          />
        ))
      )}
      {Array.from({ length: tailPad }, (_, i) => (
        <Text key={`p${i}`}> </Text>
      ))}
      {thinkingTailLines.map((line, i) => (
        <LineView key={`t${i}`} line={line} />
      ))}
      {agentTailLines.map((line, i) => (
        <LineView key={`a${i}`} line={line} />
      ))}
      {activeTool ? <RunningToolRow block={activeTool} /> : null}
      {hitl ? <HitlPrompt hitl={hitl} approval={approval} promptLines={hitlPromptLines} /> : null}
      {slashHint ? (
        <LineView
          line={slashHintLine(
            slashCandidates,
            Math.min(slashSel, Math.max(0, slashCandidates.length - 1)),
            input,
            columns,
          )}
        />
      ) : null}
      <LineView line={approval && !inExplain ? approvalLine : inputLine} />
      <StatusBar />
      {exitHint ? (
        <Text dimColor>Press Ctrl+C again to exit (interrupts the run while running)</Text>
      ) : null}
    </Box>
  )
}
