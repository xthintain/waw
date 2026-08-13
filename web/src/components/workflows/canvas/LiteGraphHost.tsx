import { forwardRef, useEffect, useImperativeHandle, useRef } from 'react'
import '@comfyorg/litegraph/style.css'
import { LGraph, LGraphCanvas } from '@comfyorg/litegraph'
import type { LGraphNode } from '@comfyorg/litegraph'
import type { CanvasGraphModel, CanvasNodeDef } from './types'
import { registerWorkflowNodes } from './node-registry'
import { lgraphToModel, modelToLGraph } from './graph-sync'
import { RUN_TONE_COLORS, type CanvasNodeRunTone } from './apply-run-progress'

const WAW_ID_PROPERTY = 'wawId'

export type LiteGraphHostHandle = {
  getModel: () => CanvasGraphModel
  setModel: (model: CanvasGraphModel) => void
  applyTones: (tones: Record<string, CanvasNodeRunTone>) => void
  fitView: () => void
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
  const colors = RUN_TONE_COLORS[tone]
  node.color = colors.color || undefined
  node.bgcolor = colors.bgcolor || undefined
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
        modelToLGraph(initialModel, graph)
      } finally {
        suppressChangeRef.current = false
      }
      applyReadOnly(canvas, lockedRef.current)
      graph.setDirtyCanvas(true, true)

      const resizeCanvas = () => {
        canvas.resize(rootEl.clientWidth, rootEl.clientHeight)
        graph.setDirtyCanvas(true, true)
      }
      resizeCanvas()

      const resizeObserver =
        typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(resizeCanvas)
      resizeObserver?.observe(rootEl)

      return () => {
        resizeObserver?.disconnect()
        graph.onAfterChange = undefined
        canvas.clear()
        graph.clear()
        graph.detachCanvas(canvas)
        canvasRef.current = null
        graphRef.current = null
      }
    }, [defs, initialModel])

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
