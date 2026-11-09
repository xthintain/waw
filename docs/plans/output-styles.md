# 正文版式（Output Styles）方案与实施计划

> 状态：已实现（2026-11-06）；2026-11-09 按 DeepSeek Harness 的思路精简——正文结构与证据变成固定规则，版式只保留语气与篇幅。
>
> 目标：让模型**按给定版式组织正文**，而不是在本机渲染层硬改文本。

## 1. 背景

当前 TUI / desktop 的正文约束集中在 `tui/src/agent/system-prompt.ts`：

- `BODY_LAYOUT_RULES`：结论先行、两级标题、证据与风险等，只有**一套**结构。
- `RENDER_HINTS`：终端的 Markdown 渲染能力与限制。
- `DIALOGUE_OUTPUT_RULES`：收尾三要素总结。

只有一套版式带来两个问题：

1. **风格无法表达**：用户想要“简洁 / 专业 / 可爱”时，模型没有可依据的写法，只能靠临场发挥；
   想稳定得到某种版式，就会落到本机对文本做后处理——那是渲染层在猜语义，脆弱且会破坏代码块、
   路径、日志原文。
2. **约束互相打架**：例如“不要 emoji”与“可爱一点”冲突，模型只能自行取舍，结果不稳定。

正确的位置是 **system prompt**：把每种版式的结构、语气、允许/禁止的写法写清楚，让模型在生成
时就按该版式输出。渲染层继续只负责“怎么画”，不负责“改成什么风格”。

## 2. 目标与非目标

### 目标

- 设计三种可直接执行的版式：**简洁（concise）**、**专业（professional）**、**可爱（cute）**。
- 版式定义进入 system prompt，包含语气、篇幅、表情边界与切换规则；正文结构由固定的
  `BODY_LAYOUT_RULES` 负责。
- 支持一个**默认版式**（配置项），并允许用户在对话里明确点名切换（“用专业版式”“可爱一点”）。
- 默认行为与现在一致（简洁），不改变工具纪律、三要素总结与事实要求。
- 不改任何本地 Markdown 渲染/后处理逻辑。

### 非目标（本期）

- 不做版式选择器 UI（TUI `/style`、desktop 设置项）——先验证 prompt 效果，再决定是否需要。
- 不做按会话持久化的版式覆盖（默认值来自配置；单轮点名只影响该轮）。
- 不把版式做成插件可注入的 prompt section——远程工作区的 run 只保留 skills 段，静态 base 才能
  保证每种组合下都生效（与 `STAGE_METHOD_RULES` 同样的原因）。

## 3. 三种版式

结构不由版式决定：结论先行、两级标题、一层列表、证据与风险单列是所有版式共享的固定规则
（`BODY_LAYOUT_RULES`）。版式只回答「说多长、什么语气」。

| id             | 名称 | 适用场景                           | 篇幅               | 语气                     |
| -------------- | ---- | ---------------------------------- | ------------------ | ------------------------ |
| `concise`      | 简洁 | 默认；日常问答、单点改动           | ≤15 行，通常不分节 | 直陈、克制、不寒暄       |
| `professional` | 专业 | 汇报、评审、交接、事故说明         | 最多 3 个 `##`     | 中性、精确、可归档       |
| `cute`         | 可爱 | 轻松对话、非正式解释、用户明确要求 | 2–4 条短列表       | 温和、短句、可少量语气词 |

### 3.1 简洁

- 第一行给结论；不写“好的 / 我来 / 先说背景”。
- 通常不分节；用「标签：值」或 3–5 条短列表承载依据与动作。
- 总长尽量控制在 15 行内（代码本身更长时除外）；风险与未验证项仍要写。

### 3.2 专业

- 固定顺序：结论 → 依据/影响 → 做法 → 风险与未验证。
- 用 `##` 分节（最多 3 个）；结论必须带证据：`file:line`、命令、指标或日志原文。
- 失败、假设与边界条件单独列出；不要把未验证写成通过。
- 语气中性、可归档，不用口语、感叹号和表情。

### 3.3 可爱

- 开头一句温和应答（不超过一行），然后给要点。
- 不用 `##`；用 `**加粗**` 短标签或 2–4 条短列表，句子短。
- 每节最多一个表情，不堆叠、不用表情替代信息；代码、路径、命令保持原样。
- 允许“呀/啦/哦”等语气词，但不影响信息密度；错误也照实说。

## 4. 注入机制

```text
config.json / WAW_OUTPUT_STYLE
        │  (默认版式 id)
        ▼
config/output-style.ts          仅词汇：id / label / 校验 / 默认值
        │
        ▼
agent/output-styles.ts          版式正文：语气、篇幅、目录
        │
        ▼
buildSystemPrompt({ outputStyle })
        │
        ├─ BODY_LAYOUT_RULES       固定结构（结论先行、证据与风险、两级标题、一层列表）
        ├─ outputStyleSection()    当前版式规则 + 其他版式的一句话目录
        └─ RENDER_HINTS            终端能画什么（所有版式共享）
```

### 4.1 提示词结构

`outputStyleSection(active)` 输出：

```markdown
## 正文版式（当前：简洁）

- 版式只作用于最终总结；工具调用之间不写正文，因此不存在「过程中的第一行」。
- 版式只管语气与篇幅；证据、三要素总结与工具纪律不因版式改变。
- 不用 emoji 做装饰，除非当前版式允许（可爱：每节最多一个）。
- 用户本轮明确点名版式时，以用户为准；否则用当前版式。一次回答只用一个版式，不要混搭。
- <当前版式规则…>
- 其他版式（用户点名时可切换）：
  专业：…
  可爱：…
```

### 4.2 优先级

1. 用户本轮明确点名的版式（“用专业版式”“可爱一点”）——覆盖默认值。
2. 配置的默认版式（`outputStyle`，缺省 `concise`）。
3. 模型不得自行根据话题猜测版式；没有点名就用默认。

### 4.3 配置

```jsonc
// ~/.waw/tui/config.json
{
  "outputStyle": "professional", // concise | professional | cute
}
```

- 环境变量 `WAW_OUTPUT_STYLE` 优先于文件。
- 非法值回落到文件值/默认值，不让一个拼写错误破坏启动。
- 现有配置文件没有该字段时按 `concise` 处理，行为与现在一致。

## 5. 文件与改动范围

| 文件                                     | 改动                                                                    |
| ---------------------------------------- | ----------------------------------------------------------------------- |
| `tui/src/config/output-style.ts`（新增） | `OutputStyleId`、`OUTPUT_STYLE_IDS`、`DEFAULT_OUTPUT_STYLE`、校验       |
| `tui/src/agent/output-styles.ts`（新增） | 三种版式的语气/篇幅规则与 `outputStyleSection()`                        |
| `tui/src/agent/system-prompt.ts`         | `SystemPromptCtx.outputStyle`；注入版式段；`BODY_LAYOUT_RULES` 去风格化 |
| `tui/src/agent/composition.ts`           | 每次组 prompt 时读取 `config.outputStyle`（主 run 与 subagent）         |
| `tui/src/config/index.ts`                | `AppConfig.outputStyle`、文件/环境变量解析、`ConfigPatch.outputStyle`   |
| `tui/src/feed/api-llm.ts`                | `reconfigure` 接受并立即生效（下一次 run 读到）                         |
| `tui/src/agent/system-prompt.test.ts`    | 默认版式、切换后的当前版式、三种版式目录                                |
| `tui/src/config/index.test.ts`           | 默认值、文件覆盖、环境变量覆盖、非法值回退                              |
| `docs/tui.md`                            | 记录版式设置与优先级                                                    |

不触碰：`stream/annotate.ts`、`lib/normalize-markdown.ts`、desktop 渲染组件、协议与存储。

## 6. 影响面与风险

| 项          | 评估                                                                   |
| ----------- | ---------------------------------------------------------------------- |
| 协议 / 存储 | 无变化；版式只体现在 system prompt 与配置字段                          |
| 既有会话    | 无迁移；旧配置缺省 concise，与当前输出风格最接近                       |
| token 成本  | 每次请求增加约 150–250 tokens（版式段）；规则已压缩为语气与篇幅        |
| 行为回归    | 默认版式仍要求结论先行与三要素总结；风险低                             |
| 冲突        | emoji 默认关闭，克制的例外只给可爱版式（每节最多一个），写在共享规则里 |
| 远端工作区  | 版式是静态 base prompt，远程 run 也会生效                              |

回滚：整体回滚本次提交即可；配置字段未知时旧版本会忽略，不阻塞启动。

## 7. 验证

- 单测：
  - 默认 buildSystemPrompt 含 `正文版式（当前：简洁）` 与三种版式目录；
  - `outputStyle: 'professional'` / `'cute'` 时当前版式与规则正确；
  - 共享不变量（结论先行、三要素）仍在；
  - 配置：默认 / 文件 / 环境变量 / 非法值四条路径。
- 真实 run：同一问题分别用默认、专业、可爱各跑一轮，确认：
  - 结构符合 `BODY_LAYOUT_RULES`（结论先行、证据、风险单列）；
  - 代码块、路径、日志未被改写；
  - 三要素总结仍完整；
  - 用户在对话中点名切换时，下一轮生效。
- 门禁：`pnpm --filter @waw/tui typecheck`（排除并发会话的未提交改动）、相关 vitest、ESLint。

## 8. 实施顺序

1. `config/output-style.ts` + `agent/output-styles.ts`（纯函数，无接线）。
2. `system-prompt.ts` 注入版式段与共享规则调整；补 prompt 单测。
3. `config/index.ts` + `composition.ts` + `feed/api-llm.ts` 接线；补 config 单测。
4. `docs/tui.md` 更新；真实 run 复核。
5. 提交并推送。

## 9. 待确认

- 是否需要 TUI `/style` 与 desktop 设置项（本期非目标，确认后再做）。
- 默认版式是否保持 `concise`（建议保持，最接近现状）。
