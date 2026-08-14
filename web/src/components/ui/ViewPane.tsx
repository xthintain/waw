// 视图保活 + 透明度切换：避免切页卸载重载带来的先后加载感
import type { ReactNode } from 'react'

export function ViewHost({ children }: { children: ReactNode }) {
  return <div className="relative h-full min-h-0 w-full">{children}</div>
}

export function ViewPane({
  active,
  children,
  className = '',
}: {
  active: boolean
  children: ReactNode
  className?: string
}) {
  return (
    <div
      aria-hidden={!active}
      className={[
        'absolute inset-0 overflow-auto p-6 transition-opacity duration-200 ease-out',
        active ? 'z-10 opacity-100' : 'pointer-events-none z-0 opacity-0',
        className,
      ]
        .filter(Boolean)
        .join(' ')}
    >
      {children}
    </div>
  )
}

/** 页内 Tab：相对父级高度保活切换（不做位移动画，避免 Windows 文字发糊） */
export function TabPane({
  active,
  children,
  className = '',
}: {
  active: boolean
  children: ReactNode
  className?: string
}) {
  return (
    <div
      aria-hidden={!active}
      className={[
        'min-h-0 transition-opacity duration-200 ease-out',
        active
          ? 'relative z-10 h-full opacity-100'
          : 'pointer-events-none absolute inset-0 z-0 opacity-0',
        className,
      ]
        .filter(Boolean)
        .join(' ')}
    >
      {children}
    </div>
  )
}
