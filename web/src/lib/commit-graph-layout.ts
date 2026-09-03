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

/** 树形布局：把 commit 树（每个节点至多一个 parent）画成真正的树状——
 *  根节点在顶部中央，向下逐层生长，子节点沿水平方向在父节点两侧展开，
 *  父子之间用正交折线连接。整体像一棵倒挂的树（主干 + 侧枝），而非并排竖线。
 * 输入 nodes 需为 旧→新（根在前）或任意可解析父子关系的顺序。
 */
export interface TreeLayoutNode {
  id: string
  parentId: string | null
  x: number // px
  y: number // px
}

export interface TreeLayoutResult {
  nodes: TreeLayoutNode[]
  width: number
  height: number
}

export function layoutCommitTree(
  nodes: GraphNode[],
  opts: { rowH?: number; laneW?: number; topPad?: number; leftPad?: number } = {},
): TreeLayoutResult {
  const { rowH = 40, laneW = 36, topPad = 28, leftPad = 48 } = opts

  // 建树（id -> 子节点列表）
  const childrenOf = new Map<string, GraphNode[]>()
  for (const n of nodes) childrenOf.set(n.id, [])
  let root: GraphNode | null = null
  for (const n of nodes) {
    if (n.parentId && childrenOf.has(n.parentId)) childrenOf.get(n.parentId)!.push(n)
    else if (!n.parentId) root = n
  }
  if (!root) root = nodes.find((n) => !n.parentId) ?? nodes[0] ?? null
  if (!root) {
    // 空输入兜底
    return { nodes: [], width: leftPad * 2, height: topPad * 2 }
  }

  // 后序遍历：叶子从左到右占一格，父节点 x = 首末子节点 x 的中点（子树居中）
  let leaf = 0
  const xOf = new Map<string, number>()
  const depthOf = new Map<string, number>()
  let maxDepth = 0
  const walk = (n: GraphNode, depth: number): void => {
    depthOf.set(n.id, depth)
    maxDepth = Math.max(maxDepth, depth)
    const kids = childrenOf.get(n.id) ?? []
    if (kids.length === 0) {
      xOf.set(n.id, leaf++)
      return
    }
    kids.forEach((k) => walk(k, depth + 1))
    const xs = kids.map((k) => xOf.get(k.id)!)
    xOf.set(n.id, (Math.min(...xs) + Math.max(...xs)) / 2)
  }
  walk(root, 0)
  const totalLeaves = Math.max(leaf, 1)

  // 转像素：叶子块整体水平居中于画布
  const centerLeaf = (totalLeaves - 1) / 2
  const out: TreeLayoutNode[] = nodes.map((n) => ({
    id: n.id,
    parentId: n.parentId ?? null,
    x: leftPad + (xOf.get(n.id)! - centerLeaf) * laneW,
    y: topPad + depthOf.get(n.id)! * rowH,
  }))
  return {
    nodes: out,
    width: leftPad * 2 + totalLeaves * laneW,
    height: topPad * 2 + (maxDepth + 1) * rowH,
  }
}
