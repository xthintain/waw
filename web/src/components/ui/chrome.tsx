import type { SVGProps } from 'react'

/** 与 global.css `.ui-*` 对齐的 class 常量，便于拼接 font-mono 等修饰 */
export const fieldClass = 'ui-field'
export const selectClass = 'ui-select'
export const btnPrimaryClass = 'ui-btn-primary'
export const btnGhostClass = 'ui-btn-ghost'
export const btnDangerClass = 'ui-btn-danger'

/** 展开/折叠 chevron（统一替代 ▾▸▴） */
export function AccordionChevron({
  expanded,
  className = '',
  ...rest
}: {
  expanded: boolean
  className?: string
} & SVGProps<SVGSVGElement>) {
  return (
    <svg
      viewBox="0 0 24 24"
      aria-hidden
      className={`h-3.5 w-3.5 shrink-0 text-current transition-transform duration-200 ${
        expanded ? 'rotate-180' : ''
      } ${className}`}
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      {...rest}
    >
      <path d="M6 9l6 6 6-6" />
    </svg>
  )
}
