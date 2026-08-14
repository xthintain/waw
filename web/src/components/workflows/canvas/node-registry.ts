import { LGraphNode, LiteGraph } from '@comfyorg/litegraph'
import type { LGraphCanvas } from '@comfyorg/litegraph'
import { categoryVisual } from './category-style'
import type { CanvasNodeDef } from './types'

const NODE_TYPE_PREFIX = 'waw/'
const DELETE_BUTTON_NAME = 'waw_delete'
const DELETE_BTN_SIZE = 18

/** title button 实例（包未导出 LGraphButton 类型） */
type TitleButton = ReturnType<LGraphNode['addTitleButton']>

type WidgetOptions<TValues> = {
  multiline?: boolean
  values?: TValues
}

type WidgetSpec =
  | { type: 'combo'; value: string | number; options: WidgetOptions<string[]> }
  | { type: 'number'; value: number; options?: WidgetOptions<number[]> }
  | { type: 'text'; value: string; options?: WidgetOptions<string[]> }
  | { type: 'toggle'; value: boolean; options?: WidgetOptions<boolean[]> }

function workflowNodeType(classType: string): string {
  return `${NODE_TYPE_PREFIX}${classType}`
}

function liteGraphSlotType(type: string): string {
  return type === 'ANY' ? '*' : type
}

function defaultWidgetValue(input: CanvasNodeDef['inputs'][number]): unknown {
  if (Object.prototype.hasOwnProperty.call(input, 'default')) return input.default
  if (input.options?.length) return input.options[0]
  if (input.type === 'BOOLEAN') return false
  if (input.type === 'INT' || input.type === 'FLOAT') return 0
  if (input.type === 'STRING') return ''
  return undefined
}

function widgetSpecForInput(input: CanvasNodeDef['inputs'][number]): WidgetSpec | null {
  const value = defaultWidgetValue(input)

  if (input.options?.length) {
    return {
      type: 'combo',
      value: String(value ?? input.options[0]),
      options: { values: input.options },
    }
  }

  if (input.type === 'BOOLEAN') {
    return { type: 'toggle', value: Boolean(value) }
  }

  if (input.type === 'INT' || input.type === 'FLOAT') {
    const numericValue = typeof value === 'number' ? value : Number(value ?? 0)
    return { type: 'number', value: Number.isFinite(numericValue) ? numericValue : 0 }
  }

  if (input.type === 'STRING') {
    return {
      type: 'text',
      value: typeof value === 'string' ? value : String(value ?? ''),
      options: input.multiline ? { multiline: true } : undefined,
    }
  }

  return null
}

/** LiteGraph 自带 title button 用 PrimeIcons；这里改成清晰的 × 删除键 */
function styleDeleteButton(button: TitleButton): void {
  button.getWidth = () => DELETE_BTN_SIZE
  button.draw = function drawDeleteButton(ctx: CanvasRenderingContext2D, x: number, y: number) {
    if (!this.visible) return

    const size = DELETE_BTN_SIZE
    const drawX = x + this.xOffset
    const drawY = y + this.yOffset
    this._last_area[0] = drawX
    this._last_area[1] = drawY
    this._last_area[2] = size
    this._last_area[3] = size

    const { fillStyle, strokeStyle, lineWidth, lineCap } = ctx
    ctx.beginPath()
    if (typeof ctx.roundRect === 'function') {
      ctx.roundRect(drawX, drawY, size, size, 4)
    } else {
      ctx.rect(drawX, drawY, size, size)
    }
    ctx.fillStyle = 'rgba(0,0,0,0.28)'
    ctx.fill()

    const inset = 5
    ctx.strokeStyle = 'rgba(255,255,255,0.95)'
    ctx.lineWidth = 1.6
    ctx.lineCap = 'round'
    ctx.beginPath()
    ctx.moveTo(drawX + inset, drawY + inset)
    ctx.lineTo(drawX + size - inset, drawY + size - inset)
    ctx.moveTo(drawX + size - inset, drawY + inset)
    ctx.lineTo(drawX + inset, drawY + size - inset)
    ctx.stroke()

    ctx.fillStyle = fillStyle
    ctx.strokeStyle = strokeStyle
    ctx.lineWidth = lineWidth
    ctx.lineCap = lineCap
  }
}

function attachDeleteButton(node: LGraphNode): void {
  const button = node.addTitleButton({
    name: DELETE_BUTTON_NAME,
    text: '×',
    height: DELETE_BTN_SIZE,
    fontSize: 14,
    xOffset: -6,
  })
  styleDeleteButton(button)

  const prev = node.onTitleButtonClick?.bind(node)
  node.onTitleButtonClick = function onTitleButtonClick(
    clicked: TitleButton,
    canvas: LGraphCanvas,
  ) {
    if (clicked.name === DELETE_BUTTON_NAME) {
      if (canvas.read_only || this.block_delete || this.ignore_remove || this.removable === false) {
        return
      }
      this.graph?.remove(this)
      return
    }
    prev?.(clicked, canvas)
  }
}

function clearWorkflowNodeTypes(): void {
  for (const type of Object.keys(LiteGraph.registered_node_types)) {
    if (type.startsWith(NODE_TYPE_PREFIX)) {
      LiteGraph.unregisterNodeType(type)
    }
  }
}

export function registerWorkflowNodes(defs: CanvasNodeDef[]): void {
  clearWorkflowNodeTypes()

  for (const def of defs) {
    const type = workflowNodeType(def.classType)
    const visual = categoryVisual(def.category)

    class WorkflowNode extends LGraphNode {
      constructor(title = def.displayName) {
        super(title, type)
        this.title = title
        this.properties = { ...this.properties }
        this.color = visual.title
        this.bgcolor = visual.body
        this.boxcolor = visual.accent
        this.properties.wawTitleColor = visual.title
        this.properties.wawBodyColor = visual.body

        for (const input of def.inputs) {
          this.addInput(input.name, liteGraphSlotType(input.type))
          const widget = widgetSpecForInput(input)
          if (!widget) continue

          this.properties[input.name] = widget.value
          this.addWidget(
            widget.type,
            input.name,
            widget.value,
            (value: unknown) => {
              this.properties[input.name] = value as string | number | boolean
            },
            widget.options,
          )
        }

        for (const output of def.outputs) {
          this.addOutput(output.name, liteGraphSlotType(output.type))
        }

        attachDeleteButton(this)
      }
    }

    WorkflowNode.title = def.displayName
    WorkflowNode.type = type
    WorkflowNode.category = def.category
    LiteGraph.registerNodeType(type, WorkflowNode)
  }
}
