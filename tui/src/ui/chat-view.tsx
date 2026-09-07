// 聊天主视图：Static 滚动流（已完成块 → 终端原生缓冲区）+ 动态区（流式尾巴/运行工具/HITL/输入行）。
// 键位（用户确认）：Esc 中断；Ctrl+C 运行中=中断、空闲双击退出；Ctrl+D 退出；Ctrl+O 展开最近工具输出。
import { Box, Static, Text, useApp, useInput } from 'ink'
import { useEffect, useRef, useState } from 'react'
import { SHELL_HITL_APPROVE, SHELL_HITL_DENY } from '@waw/shared-types'
import { truncateLines } from '../state/blocks.js'
import { useChatStore } from '../state/chat-store.js'
import { controller } from '../runtime.js'
import { COLOR, SYMBOL } from '../theme.js'
import { BlockView } from './render-block.js'
import { HitlPrompt } from './hitl-prompt.js'
import { RunningToolRow } from './tool-call-block.js'
import { StatusBar } from './status-bar.js'
import { TextInput } from './text-input.js'

/** 动态区流式文本只渲染尾部行数（固化进 Static 后全量可回看） */
const STREAM_TAIL_LINES = 50
/** Ctrl+C 双击退出窗口 */
const DOUBLE_CTRL_C_MS = 800

function streamTail(text: string): string {
  return truncateLines(text, 0, STREAM_TAIL_LINES).text
}

export function ChatView() {
  const chat = useChatStore()
  const { exit } = useApp()
  const [input, setInput] = useState('')
  const [exitHint, setExitHint] = useState(false)
  const lastCtrlC = useRef(0)

  useEffect(() => {
    void controller.bootstrap()
  }, [])

  const hitl = chat.activeHitl
  const approval = hitl != null && hitl.kind !== 'prompt' && hitl.kind !== 'present'

  useInput((ch, key) => {
    if (key.escape) {
      if (chat.busy) controller.interrupt()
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
      // 审批类只认 y/n，Enter 不作为
      return
    }
    if (key.ctrl) {
      if (ch === 'c') {
        if (chat.busy) {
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
        chat.expandLastToolOutput()
        return
      }
      return
    }
    if (approval && !key.meta) {
      const lower = ch.toLowerCase()
      if (lower === 'y' || lower === 'n') {
        controller.respondHitl(lower === 'y' ? SHELL_HITL_APPROVE : SHELL_HITL_DENY)
      }
    }
  })

  return (
    <Box flexDirection="column">
      <Static key={chat.generation} items={chat.finalized}>
        {(block) => <BlockView key={block.id} block={block} />}
      </Static>
      {chat.thinkingText ? (
        <Text dimColor color={COLOR.thinking}>
          ✻ {streamTail(chat.thinkingText)}
        </Text>
      ) : null}
      {chat.agentText ? <Text>{streamTail(chat.agentText)}</Text> : null}
      {chat.activeTool ? <RunningToolRow block={chat.activeTool} /> : null}
      {hitl ? <HitlPrompt hitl={hitl} approval={approval} /> : null}
      <Box>
        <Text color={COLOR.accent}>{SYMBOL.user} </Text>
        {approval ? (
          <Text dimColor>（等待批准：Y 批准 / n 拒绝）</Text>
        ) : (
          <TextInput value={input} onChange={setInput} enabled={!approval} />
        )}
      </Box>
      <StatusBar />
      {exitHint ? <Text dimColor>再按一次 Ctrl+C 退出（运行中退出将中断当前 run）</Text> : null}
    </Box>
  )
}
