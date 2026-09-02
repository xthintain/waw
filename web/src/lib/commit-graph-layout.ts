// commit 树图形布局：把 commit DAG（每个节点带 parentId）排布为
// GitKraken / VS Code Git Graph 风格的竖排 lane 图。
//
// 算法（自研，参考 VS Code Git Graph 的 lane 分配）：
//   - 按 旧→新 处理（父总是先于子出现，保证父 lane 已知）
//   - 子优先继承父 lane（线性链同列）；父的 lane 只允许第一个子继承，
//     其余子（分叉）开新 lane 并记录 parentLane=父真实 lane 画斜线
//   - freeLanes 复用被释放的 lane（合并/分支结束后归还）
// 输出行序为 新→旧（渲染时从上到下 = 最新在上）。

export interface GraphNode {
  id: string
  parentId: string | null
}

export interface GraphRow {
  nodeId: string
  /** 该 commit 所在 lane（列） */
  lane: number
  /** 到父 commit 所在 lane 的连线目标（null=根） */
  parentLane: number | null
  /** 该行左侧需保留贯穿竖线的 lane 集合 */
  activeLanes: number[]
}

const LANE_W = 18 // 每 lane 横向间距（px）

/** 分配 lane：输入 nodes 为 旧→新。 */
export function layoutCommitGraph(nodes: GraphNode[]): GraphRow[] {
  const laneOf = new Map<string, number>()
  const freeLanes = new Set<number>()
  const occupied = new Set<number>()
  /** parentId -> 已继承该父 lane 的子 id（保证只一个子继承父 lane） */
  const reservedByParent = new Map<string, string>()

  function allocLane(): number {
    if (freeLanes.size) {
      const l = Math.min(...freeLanes)
      freeLanes.delete(l)
      occupied.add(l)
      return l
    }
    let l = 0
    while (occupied.has(l)) l++
    occupied.add(l)
    return l
  }

  const rows: GraphRow[] = [] // 旧→新顺序处理
  for (const n of nodes) {
    let lane: number
    let parentLane: number | null = null
    if (n.parentId && laneOf.has(n.parentId)) {
      const pLane = laneOf.get(n.parentId)!
      parentLane = pLane
      const reservedFor = reservedByParent.get(n.parentId)
      if (reservedFor != null && reservedFor !== n.id) {
        // 父 lane 已被兄弟继承 → 本子开新 lane（分叉）
        lane = allocLane()
      } else {
        lane = pLane
        reservedByParent.set(n.parentId, n.id)
      }
    } else {
      lane = allocLane()
    }
    laneOf.set(n.id, lane)
    rows.push({ nodeId: n.id, lane, parentLane, activeLanes: [] })
  }

  // 后处理 activeLanes：每行的贯穿线 = 该行及更旧仍被引用的 lane。
  // 简化：从新→旧扫一遍，维护「未来（更旧）还会出现的 lane」集合。
  const futureLaneUse = new Set<number>()
  for (let i = rows.length - 1; i >= 0; i--) {
    const row = rows[i]
    if (!row) continue
    row.activeLanes = [...new Set([...futureLaneUse, row.lane])].sort((a, b) => a - b)
    if (row.parentLane != null) futureLaneUse.add(row.parentLane)
  }

  return rows.reverse() // 新→旧（渲染从上到下）
}

export function laneX(lane: number): number {
  return 10 + lane * LANE_W // 左侧留边距
}

/** 图的总宽度（由最大 lane 决定） */
export function graphWidth(rows: GraphRow[]): number {
  const maxLane = rows.reduce((m, r) => Math.max(m, r.lane), 0)
  return laneX(maxLane) + LANE_W
}
