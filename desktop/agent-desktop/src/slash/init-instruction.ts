import type { TuiInitIoKind, TuiInitScan } from '../agent/tui-types'

/**
 * `/init` 的 prompt 构造（纯函数）。
 *
 * 面板的勾选只决定「把哪些抽样放进 prompt」，不决定模型能看哪里：prompt
 * 明确要求它用 `code::map` + `rg` + `read_file` 复核，并在结论里区分
 * 「已核实」与「未验证」。这样扫描过期、正则漏符号都不会变成假结论。
 */
export interface InitPromptInput {
  /** 用户想了解的指定部分（可空）。 */
  scope: string
  scan: TuiInitScan
  selectedCategories: string[]
  selectedModules: string[]
  /** 补充问题（面板输入框），可空。 */
  question?: string
}

const KIND_LABEL: Record<TuiInitIoKind, string> = {
  read_file: '读文件',
  write_file: '写文件',
  network: '网络',
  db: '数据库',
  shell: '子进程',
}

const CATEGORY_LIMIT = 24
const MODULE_LIMIT = 60
const IO_LIMIT = 30
const EXPORT_LIMIT = 8

function clip(rows: string[], limit: number): { rows: string[]; more: number } {
  return { rows: rows.slice(0, limit), more: Math.max(0, rows.length - limit) }
}

function moduleLine(path: string, exports: string[], entry: boolean, language: string): string {
  const symbols = exports.slice(0, EXPORT_LIMIT).join(', ')
  return `- \`${path}\` (${language}${entry ? ', entry' : ''})${symbols ? `: ${symbols}` : ''}`
}

/**
 * `/init <部分>` 的自动勾选：按分类名/模块路径做大小写无关的子串匹配。
 * 没有命中时返回空数组，调用方据此回退到「全选」，而不是开始一个空范围。
 */
export function matchScanScope(
  scan: TuiInitScan,
  scope: string,
): { categories: string[]; modules: string[] } {
  const needle = scope.trim().toLowerCase()
  if (!needle) return { categories: [], modules: [] }
  const categories = scan.categories
    .filter((category) => category.name.toLowerCase().includes(needle))
    .map((category) => category.name)
  const modules = scan.modules
    .filter((module) => module.path.toLowerCase().includes(needle))
    .map((module) => module.path)
  return { categories, modules }
}

export function buildInitPrompt(input: InitPromptInput): string {
  const { scan } = input
  const scope = input.scope.trim()
  const question = (input.question ?? '').trim()
  const categories = new Set(input.selectedCategories)
  const modules = new Set(input.selectedModules)

  const pickedModules = scan.modules.filter((module) =>
    modules.size > 0
      ? modules.has(module.path)
      : categories.size > 0
        ? categories.has(scan.categories.find((c) => module.path.startsWith(`${c.name}/`))?.name ?? '')
        : true,
  )
  const pickedFiles = new Set(pickedModules.map((module) => module.path))
  const pickedPoints = scan.ioPoints.filter((point) => pickedFiles.has(point.file))
  const pickedCategories = scan.categories.filter(
    (category) =>
      pickedModules.some((module) => module.path.startsWith(`${category.name}/`)) ||
      (modules.size === 0 && (categories.size === 0 || categories.has(category.name))),
  )

  const categoryBlock = clip(
    pickedCategories.map((c) => `- \`${c.name}\` — ${c.files} 个文件 / ${c.dirs} 个子目录`),
    CATEGORY_LIMIT,
  )
  const moduleBlock = clip(
    pickedModules.map((m) => moduleLine(m.path, m.exports, m.entry, m.language)),
    MODULE_LIMIT,
  )
  const ioBlock = clip(
    pickedPoints.map(
      (point) =>
        `- [${KIND_LABEL[point.kind]}] \`${point.file}:${point.line}\` — ${point.snippet}`,
    ),
    IO_LIMIT,
  )
  const manifestBlock = scan.manifests
    .slice(0, 12)
    .map((m) => `- \`${m.path}\`${m.name ? ` (${m.name})` : ''}`)

  const lines: string[] = [
    '请先对项目做一次**只读的认知梳理**（/init）。下面是宿主扫描的抽样结果，可能过期或漏项。',
    '',
    `- 扫描根目录：\`${scan.root}\``,
    `- 扫描时间：${scan.scannedAt}`,
    `- 覆盖：${scan.categories.length} 个分类 / ${scan.modules.length} 个模块 / ${scan.ioPoints.length} 个读写点${scan.truncated ? '（已截断，仅抽样）' : ''}`,
    '',
    '## 一、用户关注的范围',
    scope ? `指定部分：**${scope}**` : '未指定：请按目录分类给出全貌，再挑 2–3 条主链路深入。',
    question ? `\n补充问题：${question}` : '',
    '',
    '## 二、扫描结果（供你核对，不要直接当结论）',
    '',
    '### 分类',
    ...(categoryBlock.rows.length ? categoryBlock.rows : ['- （无）']),
    categoryBlock.more ? `- …另有 ${categoryBlock.more} 个分类未列出` : '',
    '',
    '### 模块与导出符号',
    ...(moduleBlock.rows.length ? moduleBlock.rows : ['- （无）']),
    moduleBlock.more ? `- …另有 ${moduleBlock.more} 个模块未列出` : '',
    '',
    '### 关键读写点',
    ...(ioBlock.rows.length ? ioBlock.rows : ['- （无）']),
    ioBlock.more ? `- …另有 ${ioBlock.more} 个读写点未列出` : '',
    '',
    '### manifest',
    ...(manifestBlock.length ? manifestBlock : ['- （无）']),
    '',
    '## 三、你必须做的核实（不要跳过）',
    '1. `code::map` 查看 structure，确认目录分类与实际一致；勾选过的分类优先。',
    '2. 对关键模块用 `code::map` 的依赖/importers 追一层调用链，确认入口 → 业务 → 存储/网络的走向。',
    '3. 用 `shell::exec` + `rg` 验证方法名与调用点；用 `fs::read_file` 读关键文件的开头与核心函数。',
    '4. 只读：**不要修改、创建或删除任何文件**，也不要运行有副作用的命令。',
    '',
    '## 四、输出格式（≤120 行）',
    '- 项目一句话：它是什么、给谁用。',
    '- 目录分类地图：每个分类一行，写职责，不写技术栈清单。',
    '- 模块与方法：`file:line` + 方法/类型名 + 一句话职责；只列你实际核实过的。',
    '- 关键读写点：读/写/网络/DB/子进程，按链路排序。',
    '- 主链路走向：从入口到数据落点，标出跨服务/跨进程边界。',
    '- 未验证项与风险：明确写「未验证：…」，不要用猜测填空。',
    '- 不要粘贴大段源码；引用单行即可。',
  ]

  return lines.filter((line) => line !== undefined).join('\n').replace(/\n{3,}/g, '\n\n')
}
