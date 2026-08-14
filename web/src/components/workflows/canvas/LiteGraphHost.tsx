import { forwardRef, useEffect, useImperativeHandle, useRef } from 'react'
import '@comfyorg/litegraph/style.css'
import { LGraph, LGraphCanvas, LiteGraph } from '@comfyorg/litegraph'
import type { LGraphNode } from '@comfyorg/litegraph'
import type { CanvasGraphModel, CanvasNodeDef } from './types'
import { registerWorkflowNodes } from './node-registry'
import { lgraphToModel, modelToLGraph } from './graph-sync'
import { RUN_TONE_COLORS, type CanvasNodeRunTone } from './apply-run-progress'

const WAW_ID_PROPERTY = 'wawId'
const NODE_TYPE_PREFIX = 'waw/'

export type LiteGraphHostHandle = {
  getModel: () => CanvasGraphModel
  setModel: (model: CanvasGraphModel) => void
  applyTones: (tones: Record<string, CanvasNodeRunTone>) => void
  fitView: () => void
  /** 在视口中心添加节点，返回 wawId；失败返回 null */
  addNode: (classType: string) => string | null
}

export type LiteGraphHostProps = {
  defs: CanvasNodeDef[]
  initialModel: CanvasGraphModel
  locked?: boolean
  onModelChange?: () => void
}

function applyReadOnly(canvas: LGraphCanvas, locked: boolean): void {
  canvas.state.readOnly = locked
  canvas.read_only = locked
}

function findWorkflowId(node: LGraphNode): string | null {
  const rawId = node.properties[WAW_ID_PROPERTY]
  if (typeof rawId === 'string' && rawId.length > 0) return rawId
  if (typeof rawId === 'number' && Number.isFinite(rawId)) return String(rawId)
  return null
}

function applyNodeTone(node: LGraphNode, tone: CanvasNodeRunTone): void {
  const props = node.properties as Record<string, unknown>
  if (typeof props.wawTitleColor !== 'string' && typeof node.color === 'string') {
    props.wawTitleColor = node.color
  }
  if (typeof props.wawBodyColor !== 'string' && typeof node.bgcolor === 'string') {
    props.wawBodyColor = node.bgcolor
  }

  const colors = RUN_TONE_COLORS[tone]
  if (tone === 'idle') {
    node.color = typeof props.wawTitleColor === 'string' ? props.wawTitleColor : undefined
    node.bgcolor = typeof props.wawBodyColor === 'string' ? props.wawBodyColor : undefined
    return
  }
  node.color = colors.color || undefined
  node.bgcolor = colors.bgcolor || undefined
}

function nextNumericId(graph: LGraph): string {
  let max = 0
  for (const node of graph.nodes) {
    const id = findWorkflowId(node as LGraphNode)
    if (!id) continue
    const numericId = Number(id)
    if (Number.isInteger(numericId) && numericId > max) max = numericId
  }
  return String(max + 1)
}

function viewportCenter(canvas: LGraphCanvas): [number, number] {
  const scale = canvas.ds.scale || 1
  const width = canvas.canvas?.clientWidth || canvas.canvas?.width || 800
  const height = canvas.canvas?.clientHeight || canvas.canvas?.height || 600
  return [
    -canvas.ds.offset[0] + width / 2 / scale - 80,
    -canvas.ds.offset[1] + height / 2 / scale - 40,
  ]
}

export const LiteGraphHost = forwardRef<LiteGraphHostHandle, LiteGraphHostProps>(
  function LiteGraphHost({ defs, initialModel, locked = false, onModelChange }, ref) {
    const rootRef = useRef<HTMLDivElement | null>(null)
    const canvasElRef = useRef<HTMLCanvasElement | null>(null)
    const graphRef = useRef<LGraph | null>(null)
    const canvasRef = useRef<LGraphCanvas | null>(null)
    const suppressChangeRef = useRef(false)
    const lockedRef = useRef(locked)
    const onModelChangeRef = useRef(onModelChange)

    useEffect(() => {
      lockedRef.current = locked
    }, [locked])

    useEffect(() => {
      onModelChangeRef.current = onModelChange
    }, [onModelChange])

    useEffect(() => {
      const canvasEl = canvasElRef.current
      const rootEl = rootRef.current
      if (!canvasEl || !rootEl) return

      registerWorkflowNodes(defs)

      const graph = new LGraph()
      const canvas = new LGraphCanvas(canvasEl, graph)
      graphRef.current = graph
      canvasRef.current = canvas

      graph.onAfterChange = () => {
        if (!suppressChangeRef.current) onModelChangeRef.current?.()
      }

      try {
        suppressChangeRef.current = true
        // 仅在挂载时灌入初始图；之后用 setModel，避免 initialModel 变更导致整树销毁闪烁
        modelToLGraph(initialModel, graph)
      } finally {
        suppressChangeRef.current = false
      }
      applyReadOnly(canvas, lockedRef.current)
      graph.setDirtyCanvas(true, true)

      const resizeCanvas = () => {
        const w = rootEl.clientWidth
        const h = rootEl.clientHeight
        if (w <= 0 || h <= 0) return
        canvas.resize(w, h)
        graph.setDirtyCanvas(true, true)
      }
      resizeCanvas()

      let resizeRaf = 0
      const resizeObserver =
        typeof ResizeObserver === 'undefined'
          ? null
          : new ResizeObserver(() => {
              // 合并连续 resize，减轻布局抖动时的闪烁
              if (resizeRaf) window.cancelAnimationFrame(resizeRaf)
              resizeRaf = window.requestAnimationFrame(() => {
                resizeRaf = 0
                resizeCanvas()
              })
            })
      resizeObserver?.observe(rootEl)

      return () => {
        if (resizeRaf) window.cancelAnimationFrame(resizeRaf)
        resizeObserver?.disconnect()
        graph.onAfterChange = undefined
        canvas.clear()
        graph.clear()
        graph.detachCanvas(canvas)
        canvasRef.current = null
        graphRef.current = null
      }
      // initialModel 只在挂载灌入一次
    }, [defs])

    useEffect(() => {
      const canvas = canvasRef.current
      if (!canvas) return
      applyReadOnly(canvas, locked)
      canvas.setDirty(true, true)
    }, [locked])

    useImperativeHandle(
      ref,
      () => ({
        getModel: () => {
          const graph = graphRef.current
          return graph ? lgraphToModel(graph) : initialModel
        },
        setModel: (model) => {
          const graph = graphRef.current
          if (!graph) return

          try {
            suppressChangeRef.current = true
            modelToLGraph(model, graph)
          } finally {
            suppressChangeRef.current = false
          }
          graph.setDirtyCanvas(true, true)
        },
        applyTones: (tones) => {
          const graph = graphRef.current
          if (!graph) return

          for (const node of graph.nodes) {
            const graphNode = node as LGraphNode
            const workflowId = findWorkflowId(graphNode)
            applyNodeTone(graphNode, workflowId ? (tones[workflowId] ?? 'idle') : 'idle')
          }
          graph.setDirtyCanvas(true, true)
        },
        fitView: () => {
          canvasRef.current?.fitViewToSelectionAnimated({ duration: 150 })
        },
        addNode: (classType) => {
          const graph = graphRef.current
          const canvas = canvasRef.current
          if (!graph || !canvas || lockedRef.current) return null

          const type = `${NODE_TYPE_PREFIX}${classType}`
          const node = LiteGraph.createNode(type)
          if (!node) return null

          const wawId = nextNumericId(graph)
          node.properties = { ...node.properties, [WAW_ID_PROPERTY]: wawId }
          node.pos = viewportCenter(canvas)
          graph.add(node)
          graph.setDirtyCanvas(true, true)
          if (!suppressChangeRef.current) onModelChangeRef.current?.()
          return wawId
        },
      }),
      [initialModel],
    )

    return (
      <div ref={rootRef} className="h-full min-h-0 w-full overflow-hidden">
        <canvas ref={canvasElRef} className="block h-full w-full" />
      </div>
    )
  },
)
