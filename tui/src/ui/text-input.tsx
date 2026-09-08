// 单行输入状态钩子（Ink useInput 封装）：只支持尾部追加 + Backspace 删尾。
// 全屏形态：显示与光标定位由 ChatView 统一负责（useCursor 真实终端光标 = IME 锚点），
// 本钩子只管按键 → value 变化；修饰键/方向键/PgUp/PgDn 留给外层 useInput。
import { useInput } from 'ink'

export function useLineInput(
  value: string,
  onChange: (value: string) => void,
  enabled = true,
): void {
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
}
