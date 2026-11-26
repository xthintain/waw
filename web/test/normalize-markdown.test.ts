import { describe, expect, it } from 'vitest'
import {
  fixInlineMarkdownLayout,
  normalizeAssistantMarkdown,
  peelTrailingCta,
  promoteColonLinesToList,
} from '../src/lib/normalize-markdown'

const GREETING_WALL =
  '你好！很高兴见到你 😊我是你的 AI助手，可以帮你完成各种任务。我具备以下能力：- 数学计算 —四则运算等- 获取时间 —查询当前 UTC时间- 网页抓取 —请求 URL获取内容- Shell命令 —执行文件、git等操作- 浏览器自动化 —模拟真实浏览器操作网页- 知识图谱 —存储和管理结构化信息- 插件安装 —从 npm安装 MCP工具有什么我可以帮你的吗？无论是查资料、做计算、处理文件，还是别的什么，尽管说！'

const GREETING_COLON_BLOCK = `你好！我是你的智能助手，很高兴为你服务。😊
我具备多种能力，可以帮你完成各种任务，比如：

计算：四则运算、数学计算
网络访问：抓取网页内容
文件操作：在 shell 中执行命令、管理文件
浏览器自动化：操控浏览器进行网页操作
知识图谱：存储和管理结构化信息
时间查询：获取当前时间 请问
有什么我可以帮你的吗？无论是处理问题、查询信息还是执行任务，随时告诉我！`

describe('normalizeAssistantMarkdown', () => {
  it('字面量 \\n 转为换行', () => {
    expect(normalizeAssistantMarkdown('第一行\\n第二行')).toBe('第一行\n第二行')
  })

  it('压缩多余空行', () => {
    expect(normalizeAssistantMarkdown('a\n\n\n\nb')).toBe('a\n\nb')
  })

  it('剥离嵌入的工具 JSON', () => {
    const raw =
      '说明\n{"exitCode":0,"timedOut":false,"truncated":false,"stdout":"ok","stderr":""}\n结束'
    expect(normalizeAssistantMarkdown(raw)).toBe('说明\n\n结束')
  })

  it('fixInlineMarkdownLayout 冒号后列表换行', () => {
    expect(fixInlineMarkdownLayout('能力：- 数学')).toMatch(/能力：\n- 数学/)
  })

  it('加粗列表项用 -** 粘在同一行时拆开', () => {
    const raw =
      '我可以帮你：\n- **执行 shell命令** — git操作、文件读写、调用各类 CLI工具-**发起网络请求** —抓取网页内容、查询 API-**浏览器自动化** —用 browser-use驱动浏览器完成网页操作-**安装/管理 MCP 插件** —扩展工具能力-**数学计算、获取时间**等小工具有需要的话，直接告诉我你想做什么就行。'
    const out = normalizeAssistantMarkdown(raw)
    expect(out).toContain('- **执行 shell命令** — git操作、文件读写、调用各类 CLI工具')
    expect(out).toContain('- **发起网络请求** — 抓取网页内容、查询 API')
    expect(out).toContain('- **浏览器自动化** — 用 browser-use驱动浏览器完成网页操作')
    expect(out).toContain('- **安装/管理 MCP 插件** — 扩展工具能力')
    expect(out).toContain('- **数学计算、获取时间**等小工具')
    expect(out).toMatch(/小工具\n\n有需要的话/)
    expect(out).not.toMatch(/工具-\*\*/)
    expect((out.match(/^- \*\*/gm) ?? []).length).toBeGreaterThanOrEqual(5)
  })

  it('修复能力介绍行内列表与段落粘连', () => {
    const out = normalizeAssistantMarkdown(GREETING_WALL)
    expect(out).toContain('😊\n\n我是')
    expect(out).toMatch(/我具备以下能力：\n- 数学计算/)
    expect(out).toContain('等\n- 获取时间')
    expect(out).toContain('MCP 工具\n\n有什么')
    expect(out).not.toMatch(/能力：- 数学/)
    expect((out.match(/\n- /g) ?? []).length).toBeGreaterThanOrEqual(6)
  })

  it('连续「标签：描述」提升为 GFM 列表，并拆开粘连的请问/无论', () => {
    const out = normalizeAssistantMarkdown(GREETING_COLON_BLOCK)
    expect(out).toContain('- **计算**：四则运算、数学计算')
    expect(out).toContain('- **网络访问**：抓取网页内容')
    expect(out).toContain('- **时间查询**：获取当前时间')
    expect(out).toMatch(/获取当前时间\n\n请问有什么/)
    expect(out).toMatch(/吗？\n\n无论是/)
    expect(out).not.toMatch(/当前时间[^\S\n]+请问/)
    expect(out).not.toMatch(/^计算：/m)
  })

  it('已是 GFM 列表时行尾「请问」仍撕到下一段并与有什么合并', () => {
    const raw = `- **时间查询**：获取当前时间 请问\n有什么我可以帮你的吗？`
    const out = normalizeAssistantMarkdown(raw)
    expect(out).toContain('- **时间查询**：获取当前时间')
    expect(out).toMatch(/获取当前时间\n\n请问有什么我可以帮你的吗？/)
    expect(out).not.toMatch(/当前时间[^\S\n]+请问/)
  })

  it('peelTrailingCta 处理全角空格', () => {
    expect(peelTrailingCta('获取当前时间\u3000请问')).toMatch(/时间\n\n请问/)
  })

  it('promoteColonLinesToList 单行不提升', () => {
    expect(promoteColonLinesToList('注意：仅此一行')).toBe('注意：仅此一行')
  })

  it('连续 `code` — 描述 提升为列表', () => {
    const raw = `当前可用工具：

\`echo\` — 原样返回文本
\`calculator\` — 四则运算
\`current_time\` — 获取 UTC 时间`
    const out = normalizeAssistantMarkdown(raw)
    expect(out).toContain('- `echo` — 原样返回文本')
    expect(out).toContain('- `calculator` — 四则运算')
    expect(out).toMatch(/可用工具：\n- `echo`/)
  })

  it('同一行挤在一起的多个 `code` — 描述 拆成列表', () => {
    const raw =
      '**内置工具（13个，已连接）**：`echo` — 原样返回文本验证连接，`calculator` — 基础四则运算，`current_time` — 获取当前 UTC 时间，`http_fetch` — 发起网页/API 的 GET 请求，`shell_exec` — 执行 shell 命令，`browser_use` — 浏览器自动化，`human_input` — 向操作员提问，`install_plugin` / `list_plugins` / `configure_plugin` / `reload_plugin` / `uninstall_plugin` / `search_plugins` — 管理已安装的 MCP 插件。'
    const out = normalizeAssistantMarkdown(raw)
    expect(out).toContain('- `echo` — 原样返回文本验证连接')
    expect(out).toContain('- `calculator` — 基础四则运算')
    expect(out).toContain('- `http_fetch` — 发起网页/API 的 GET 请求')
    expect(out).toMatch(/- `install_plugin` \/ `list_plugins`.*— 管理已安装的 MCP 插件/)
    expect(out).toMatch(/\*\*内置工具（13个，已连接）\*\*\n- `echo`/)
    expect((out.match(/\n- `/g) ?? []).length).toBeGreaterThanOrEqual(7)
  })

  it('同一行 `code`：描述（中文冒号）也能拆成列表', () => {
    const raw =
      '**内置工具**：`echo`：原样返回文本，`calculator`：基础四则运算，`current_time`：获取 UTC 时间'
    const out = normalizeAssistantMarkdown(raw)
    expect(out).toContain('- `echo` — 原样返回文本')
    expect(out).toContain('- `calculator` — 基础四则运算')
    expect(out).toMatch(/\*\*内置工具\*\*\n- `echo`/)
  })

  it('带括号元信息的插件行提升为列表', () => {
    const raw = `\`mcp-memory\`（\`@modelcontextprotocol/server-memory\`，v2026.7.4）— 连接异常，无记忆类工具可用；
\`playwright-mcp\`（\`@playwright/mcp\`，v0.0.79）— 连接异常，无浏览器类工具可用。`
    const out = normalizeAssistantMarkdown(raw)
    expect(out).toContain(
      '- `mcp-memory`（`@modelcontextprotocol/server-memory`，v2026.7.4） — 连接异常，无记忆类工具可用',
    )
    expect(out).toContain(
      '- `playwright-mcp`（`@playwright/mcp`，v0.0.79） — 连接异常，无浏览器类工具可用',
    )
  })

  it('保留段落空行不被 strip 掉', () => {
    expect(normalizeAssistantMarkdown('第一段\n\n第二段')).toBe('第一段\n\n第二段')
  })

  it('未闭合反引号与吞进中文的行内 code 解除过度匹配', () => {
    const raw =
      '浏览器打开 `http://localhost:8765/index.html 即可玩-以后想再启动，在 `sudoku` 目录下执行：`python3 -m http.server 8765`-也可以直接双击 `index.html` 打开'
    const out = normalizeAssistantMarkdown(raw)
    expect(out).toContain('http://localhost:8765/index.html')
    expect(out).not.toMatch(/http:\/\/\n/)
    expect(out).toContain('即可玩')
    expect(out).toMatch(/`sudoku`/)
    expect(out).toMatch(/`python3 -m http\.server 8765`/)
    expect(out).toMatch(/`index\.html`/)
    expect(out).not.toMatch(/`[^`]*即可玩[^`]*`/)
  })

  it('合法短 code / URL 仍保留反引号', () => {
    const raw = '请运行 `echo hi` 并打开 `https://example.com/a?x=1` 与 `./src/main.ts`'
    const out = normalizeAssistantMarkdown(raw)
    expect(out).toContain('`echo hi`')
    expect(out).toContain('`https://example.com/a?x=1`')
    expect(out).toContain('`./src/main.ts`')
  })

  it('不拆开 URL 中的 localhost:端口', () => {
    const out = normalizeAssistantMarkdown('打开 http://localhost:8765/index.html 即可')
    expect(out).toContain('http://localhost:8765/index.html')
    expect(out).not.toMatch(/http:\/\/\n/)
  })

  it('分号后的 CLI 片段不当列表：；- git diff --check', () => {
    const raw =
      '百度上传诊断不再把完整远端路径和上游错误正文放入 msg。已通过：bdy-core 全部 Go 包测试；agent-service TypeScript 检查；- git diff --check。真实百度目录创建、真实上传成功和完整日志字段回归按计划留在 t5。我现在只做 t5 回归：构建加载修复后的 bdy-core/agent-service 到 8787，用真实百度凭据创建一次新项目快照，验证远端目录初始化是否消除 errno -7，并审计结构化日志字段与脱敏。'
    const out = normalizeAssistantMarkdown(raw)
    expect(out).toContain('检查；- git diff --check。真实百度目录创建')
    expect(out).not.toMatch(/检查；\s*\n-\s*git diff/)
    expect(out).not.toMatch(/^-\s+git diff/m)
    expect(out).toContain('我现在只做 t5 回归：构建加载修复后的')
  })

  it('已有换行时也不把 ；- git 提成列表项', () => {
    const raw = `百度上传诊断不再把完整远端路径和上游错误正文放入 msg。已通过：
bdy-core 全部 Go 包测试；
agent-service TypeScript 检查；- git diff --check。真实百度目录创建、真实上传成功和完整日志字段回归按计划留在 t5。`
    const out = normalizeAssistantMarkdown(raw)
    expect(out).toContain('检查；- git diff --check。真实百度目录创建')
    expect(out).not.toMatch(/检查；\s*\n-\s*git diff/)
  })

  it('粘连的加粗小节拆成新段，标题后 -正文 变列表且不留多余空行', () => {
    const raw =
      '计时器均正常**如何运行：**-我已在本地启动了服务器，现在浏览器打开 `http://localhost:8765/index.html` 即可玩。**体验细节：**行列高亮。**验证结果**棋盘渲染正常（无需服务器）需要我增加功能吗？'
    const out = normalizeAssistantMarkdown(raw)
    expect(out).toMatch(/均正常\n\n\*\*如何运行：\*\*/)
    expect(out).toMatch(/\*\*如何运行：\*\*\n- 我已在本地/)
    expect(out).toMatch(/\n\n\*\*体验细节：\*\*/)
    expect(out).toMatch(/\n\n\*\*验证结果\*\*/)
    expect(out).toMatch(/服务器）\n\n需要我增加/)
    expect(out).not.toMatch(/正常\*\*如何运行/)
    expect(out).not.toMatch(/\*\*如何运行：\*\*\n\n-/)
  })

  it('验证结果/如何运行粘连墙：展开列表、愈合 ❌ 换行、不加粗、不留标题后空行', () => {
    const raw =
      '验证结果（通过浏览器文本快照实测）：-棋盘9×9渲染正常，给定数字与空格区分正确-填入错误数字能正确提示「❌\n\n数字5有误」并计数-撤销、难度切换（困难）、计时器均正常如何运行：-我已在本地启动了服务器，现在浏览器打开 http://localhost:8765/index.html即可玩-以后想再启动，在 sudoku目录下执行：python3 -m http.server 8765-也可以直接双击 index.html用浏览器打开（无需服务器）'
    const out = normalizeAssistantMarkdown(raw)
    expect(out).toContain('「❌ 数字5有误」')
    expect(out).not.toMatch(/❌\n/)
    expect(out).toMatch(/实测）：\n- 棋盘9×9/)
    expect(out).toContain('- 填入错误数字能正确提示「❌ 数字5有误」并计数')
    expect(out).toContain('- 撤销、难度切换（困难）、计时器均正常')
    expect(out).toMatch(/均正常\n\n如何运行：\n- 我已在本地/)
    expect(out).toContain('- 以后想再启动')
    expect(out).toContain('- 也可以直接双击')
    expect(out).not.toMatch(/\*\*如何运行/)
    expect(out).not.toMatch(/\*\*验证结果/)
    expect(out).not.toMatch(/如何运行：\n\n-/)
  })

  it('does not split prose at a second colon', () => {
    const line =
      '结论：我上次判断有误：这台机器上确实有 kaggle CLI，只是它没有放进 `PATH`，所以 `which kaggle` 找不到它。'
    expect(normalizeAssistantMarkdown(line)).toBe(line)
  })

  it('still splits a glued second label that is a known label word', () => {
    const out = normalizeAssistantMarkdown('已完成：修复 pyproject 原因：PATH 里没有它')
    expect(out).toBe('已完成：修复 pyproject\n\n原因：PATH 里没有它')
  })

  it('keeps the blank line between a paragraph and an existing list', () => {
    const out = normalizeAssistantMarkdown('这一段写完了。\n\n- 列表项：内容')
    expect(out).toBe('这一段写完了。\n\n- 列表项：内容')
  })

  it('不改写 Windows 盘符路径（\\r/\\n/\\t 不是控制字符转义）', () => {
    // 字面量：D:\repo、D:\node_modules、C:\temp 都是真实反斜杠 + 字母。
    const raw = '打开 D:\\repo 与 D:\\node_modules，并检查 C:\\temp'
    const out = normalizeAssistantMarkdown(raw)
    expect(out).toBe('打开 D:\\repo 与 D:\\node_modules，并检查 C:\\temp')
    expect(out).not.toContain('D:epo')
    expect(out).not.toContain('\nnode_modules')
  })

  it('行内 code 里的 Windows 路径保持原样', () => {
    const out = normalizeAssistantMarkdown('目录是 `D:\\repo`，依赖在 `D:\\node_modules`')
    expect(out).toContain('`D:\\repo`')
    expect(out).toContain('`D:\\node_modules`')
  })

  it('含空格的 Windows 绝对路径不被拆行', () => {
    expect(normalizeAssistantMarkdown('C:\\Program Files\\nodejs')).toBe(
      'C:\\Program Files\\nodejs',
    )
    expect(normalizeAssistantMarkdown('C:\\Users\\me\\My Documents\\new.txt')).toBe(
      'C:\\Users\\me\\My Documents\\new.txt',
    )
  })

  it('相对反斜杠路径不被转义', () => {
    expect(normalizeAssistantMarkdown('web\\src\\node_modules')).toBe('web\\src\\node_modules')
    expect(normalizeAssistantMarkdown('src\\test')).toBe('src\\test')
  })

  it('反引号内含空格的路径保持原样', () => {
    const out = normalizeAssistantMarkdown('目录是 `C:\\Program Files\\nodejs`')
    expect(out).toContain('`C:\\Program Files\\nodejs`')
  })

  it('路径后紧跟中文散文时仍还原 \\n', () => {
    expect(normalizeAssistantMarkdown('D:\\repo\\n下一段')).toBe('D:\\repo\n下一段')
  })

  it('没有盘符前缀时仍还原真正的 \\n 转义', () => {
    expect(normalizeAssistantMarkdown('第一行\\n第二行')).toBe('第一行\n第二行')
  })
})
