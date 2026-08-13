import { LGraphNode, LiteGraph } from '@comfyorg/litegraph'
import type { CanvasNodeDef } from './types'

const NODE_TYPE_PREFIX = 'waw/'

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

    class WorkflowNode extends LGraphNode {
      constructor(title = def.displayName) {
        super(title, type)
        this.title = title
        this.properties = { ...this.properties }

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
      }
    }

    WorkflowNode.title = def.displayName
    WorkflowNode.type = type
    WorkflowNode.category = def.category
    LiteGraph.registerNodeType(type, WorkflowNode)
  }
}
