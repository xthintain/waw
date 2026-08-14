/** 与后端 isWorkflowLink 对齐的轻量判断（前端不依赖 agent-service） */
export function isWorkflowLink(v: unknown): v is [string, number] {
  return (
    Array.isArray(v) &&
    v.length === 2 &&
    typeof v[0] === 'string' &&
    typeof v[1] === 'number' &&
    Number.isInteger(v[1])
  )
}
