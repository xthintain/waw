// 轻量帧动画 Spinner（Ink 7 无内置导出；Braille 点帧，cli-spinners dots 同款）。
import { Text } from 'ink'
import { useEffect, useState } from 'react'

const FRAMES = ['⠋', '⠙', '⠹', '⠸', '⠼', '⠴', '⠦', '⠧', '⠇', '⠏'] as const
const INTERVAL_MS = 80

export function Spinner() {
  const [frame, setFrame] = useState(0)
  useEffect(() => {
    const id = setInterval(() => {
      setFrame((f) => (f + 1) % FRAMES.length)
    }, INTERVAL_MS)
    return () => clearInterval(id)
  }, [])
  return <Text>{FRAMES[frame]}</Text>
}
