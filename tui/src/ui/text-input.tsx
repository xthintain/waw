// 轻量单行文本输入（Ink useInput 封装）：只支持尾部追加 + Backspace 删尾。
// 修饰键/方向键/Tab/Enter 留给外层 useInput 处理；v1 无中途编辑（见 tui.md 已知边界）。
import { Text, useInput } from 'ink'
import { useEffect, useState } from 'react'

interface TextInputProps {
  value: string
  onChange: (value: string) => void
  /** false 时忽略全部按键（审批 HITL 占用输入行时禁用编辑） */
  enabled?: boolean
  /** 掩码字符（密码登录页） */
  mask?: string
}

export function TextInput({ value, onChange, enabled = true, mask }: TextInputProps) {
  const [shown, setShown] = useState('')
  useEffect(() => {
    setShown(mask ? mask.repeat(value.length) : value)
  }, [value, mask])

  useInput(
    (input, key) => {
      if (key.return || key.escape || key.tab) return
      if (key.ctrl || key.meta || key.shift) return
      if (
        key.upArrow ||
        key.downArrow ||
        key.leftArrow ||
        key.rightArrow ||
        key.pageUp ||
        key.pageDown
      )
        return
      if (key.backspace || key.delete) {
        onChange(value.slice(0, -1))
        return
      }
      // 粘贴换行压平为空格（单行输入）
      const flat = input.replace(/\r?\n/g, ' ')
      if (flat) onChange(value + flat)
    },
    { isActive: enabled },
  )

  return (
    <Text>
      {shown}
      <Text inverse> </Text>
    </Text>
  )
}
