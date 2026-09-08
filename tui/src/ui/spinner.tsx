// 轻量帧动画（Ink 7 无内置导出；Braille 点帧，cli-spinners dots 同款）。
// 全屏形态下 Spinner 不再是组件而是帧 hook：钉固区各行按 segment 组装后统一 clip，
// 帧变化只重绘所在行，帧高恒定无闪烁。
import { useEffect, useState } from 'react'

const FRAMES = ['⠋', '⠙', '⠹', '⠸', '⠼', '⠴', '⠦', '⠧', '⠇', '⠏'] as const
const INTERVAL_MS = 80

/** 当前动画帧字符 */
export function useSpinnerFrame(): string {
  const [frame, setFrame] = useState(0)
  useEffect(() => {
    const id = setInterval(() => {
      setFrame((f) => (f + 1) % FRAMES.length)
    }, INTERVAL_MS)
    return () => clearInterval(id)
  }, [])
  return FRAMES[frame] ?? FRAMES[0]
}
