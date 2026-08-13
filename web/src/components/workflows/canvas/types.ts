export type CanvasIoType = string

export interface CanvasNodeDef {
  classType: string
  displayName: string
  category: string
  description: string
  inputs: Array<{
    name: string
    type: CanvasIoType
    required: boolean
    default?: unknown
    options?: string[]
    multiline?: boolean
  }>
  outputs: Array<{ name: string; type: CanvasIoType }>
}

export type CanvasGraphModel = {
  /** 稳定 nodeId（与 WorkflowPrompt key 一致） */
  nodes: Array<{
    id: string
    classType: string
    title?: string
    x: number
    y: number
    /** 字面量 inputs；link 另存在 links */
    values: Record<string, unknown>
  }>
  /** dst 输入槽 ← src 输出槽 */
  links: Array<{
    srcId: string
    srcSlot: number
    dstId: string
    dstField: string
  }>
}
