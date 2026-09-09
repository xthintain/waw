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
      if (key.ctrl || key.meta) return
      // Ink 对 shift+可打印字符（如大写字母 A-Z、@#$%）也置 key.shift=true——
      // 放行单一可打印 ASCII 字符；shift+功能键（name 有值、input 为空）留给外层 useInput
      if (
        key.shift &&
        !(input.length === 1 && input.charCodeAt(0) >= 0x20 && input.charCodeAt(0) <= 0x7e)
      )
        return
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
