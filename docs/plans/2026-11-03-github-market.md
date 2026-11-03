# GitHub 市场：插件/Skill/MCP 全仓库搜索与安装（设计稿）

> 状态：**里程碑 1–4 已实现**（四源聚合搜索、GitHub tarball 安装、模型自主搜索/安装 +
> npm 仓库溯源、ClawHub ZIP 安装）。
> 目标：插件安装市场的搜索源从「仅 npm 模糊搜索」扩展为
> 「npm + GitHub 全仓库 + 官方 MCP Registry + ClawHub skill」，
> 并把搜索 → 分类 → 安装 → 激活跑在同一条链路上，复用现有 plugin-hub 的全部机制。

---

## 0. 现状盘点（设计基于此）

**链路现状**（全部已实现并测试覆盖）：

```
前端 InstallDialog（防抖）→ /api/plugin-hub/search-ref（gateway 转发）
→ agent-service PluginHubController.searchRef → npm-search.ts（registry.npmjs.org /-/v1/search）
→ 返回 SearchPluginRefHit[]（name/version/description/score）

安装：InstallDialog「npm 安装」→ resolve-ref 预览 → install-ref
→ plugin-ref-resolver.resolvePluginRef（只认 npm 包名；GitHub ref **显式报错**）
→ plugin-local-install.installNpmPackage（npm install --prefix data/plugins/<id>）
→ classify-package（SKILL.md→skill / mcpServers→mcp / 其余→plugin 聚合条目）
→ inspectStoredPlugin + store 落盘 + emitPluginsUpdated

模型自主：plugin::search（search-plugins.tool.ts）→ discoverPlugins
（installed 本地匹配 + npm 搜索合并）→ loadId / loadRef 一键安装激活
```

**关键事实（决定设计的约束）**：

1. `plugin-ref-resolver.ts:14` 明确 reject GitHub（`GITHUB_LIKE_RE`）——"GitHub 安装已
   不支持，请使用 npm 包名"。所以 GitHub 路线是**新开通道**而不是恢复旧通道。
2. `McpHubConfig.installSource` 枚举已预留 `'npm' | 'github' | 'manual'`，历史数据
   有 github 条目（只读展示）——契约上 GitHub 通道有位置。
3. `classify-package.ts` 的分类器（SKILL.md / mcp 标记 / manifest）是
   **目录无关**的：输入一个目录就能分类。npm 安装也用它，GitHub 安装天然复用。
4. 安装的落点是 `data/plugins/<id>` 的本地目录 + `StoredPluginHubEntry`，-kind 聚合
   （SkillHubConfig.files / SkillHubConfig.skills）已有"一本书多 skill"形态。
5. `installHostDir`（plugin-hub-install.ts:163+）已实现"宿主目录整书复制"，GitHub
   安装本质就是把这个 source 从本地路径换成"clone 下来的临时目录"。
6. 模型的广告面靠 `plugin::search`（`discoverPlugins`），搜索结果目前
   `source: 'installed' | 'npm'` 两类；新增 GitHub 源就是加第三类。

**两层市场（两套插件系统）事实**：web-agent 侧是 agent-service 的 plugin-hub
（本设计范围）；TUI 侧 `~/.waw/tui/plugins/` 的 `.plugin.mjs` UI 插件市场**不在范围**
（`docs/tui.md`、`docs/plugin-capability-and-modularity.md` 已论证两套刻意单向依赖，
本设计不打破）。TUI 的 MCP servers 部分若将来接，可复用 `install-host-dir` /
`import` 的数据面。

---

## 0.5 现成市场接口调研（2026-11-03 实测）

调研结论直接改变了实现形态：**不止 GitHub，还有三个可免鉴权接入的现成市场**，
因此后端做成「源适配器」（market-search.ts + 每源一个文件），而不是只写 GitHub。

| 源                    | 接口                                                                                                                                           | 鉴权           | 实测                                             | 采用              |
| --------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- | -------------- | ------------------------------------------------ | ----------------- |
| **GitHub**            | `GET https://api.github.com/search/repositories?q=&sort=&per_page=`                                                                            | 可选 token     | 正常；匿名 10 req/min                            | ✅                |
| **官方 MCP Registry** | `GET https://registry.modelcontextprotocol.io/v0.1/servers?search=&limit=&version=latest`                                                      | 免鉴权         | 正常，返回 `packages[]`/`remotes[]`/`repository` | ✅                |
| **ClawHub（skill）**  | `GET https://clawhub.ai/api/v1/search?q=&limit=`；下载 `GET /api/v1/download?slug=&owner=[&version=]`（ZIP）；无公开详情接口（预览直接读 ZIP） | 免鉴权         | 正常，rate limit 3000                            | ✅（搜索 + 安装） |
| Smithery              | `GET https://api.smithery.ai/servers`                                                                                                          | **需 API key** | 未接                                             | 后续可选          |
| Glama                 | `GET https://glama.ai/api/mcp/v1/servers`                                                                                                      | **需 API key** | 未接                                             | 后续可选          |
| mcp.so                | 无公开 REST API                                                                                                                                | —              | 仅网页                                           | 不接              |
| npm                   | `GET https://registry.npmjs.org/-/v1/search`                                                                                                   | 免鉴权         | 已有实现                                         | ✅（复用）        |

**关键收益**：

- 官方 Registry 的条目里 `packages[0].registryType === 'npm'` + `identifier` 就是
  npm 包名 → **直接复用现有 npm 安装通道**，无需新装法。
- ClawHub 的 skill 是 `SKILL.md` 目录（ZIP 下载）→ 复用现有 `classify-package` 的
  skill 分支；ZIP 解包即可（里程碑 4，见 8.3）。
- 纯 `remotes`（streamable-http）条目当前 MCP client 只支持 stdio
  （`register-mcp.ts` 只用 `StdioClientTransport`），因此**只展示、标记不可安装**，
  `meta.installable=false`。

---

## 1. 目标与非目标

**目标**

- 市场搜索覆盖 GitHub 全仓库：`repo:owner/name`、`topic:mcp`、描述关键词等自由
  组合，能搜到「既有 GitHub 仓库」也能搜到「npm 包的 GitHub 源仓库」。
- 搜索结果里每条命中可预览书/SKILL 结构（readme、skill 列表、大小、更新时间）
  再决定安装。
- 一键安装：不要求机器有 git——优先走 **GitHub tarball API**（codeload 下载 +
  解压），退化为 clone 可选。
- 安装后自动分类（skill / mcp / plugin 聚合书），跟 npm 安装同一条验收路径。
- 模型自主市场搜索（plugin::search）同步获得 GitHub 源。

**非目标**

- 不把 npm 搜索替换掉；npm 与 GitHub 并列两个源、结果合并。
- 不做 GitHub Organization 团队管理 / 登录态（第一阶段用 token env 即可）。
- 不为 GitHub 市场新建一套插件运行时——运行时仍是 tool-executor + MCP + skill 读取。
- 不动 TUI 的 UI 插件市场。

---

## 2. 总体设计

### 2.1 数据流

```
┌─ 前端 ──────────────────────────────────────────────────────┐
│ InstallDialog 三个 tab：npm / GitHub / 本地目录             │
│   GitHub tab：搜索（防抖）+ 预览面板 + 一键安装            │
└──────────────┬──────────────────────────────────────────────┘
        POST /plugin-hub/search-github    (gateway 转发)
        POST /plugin-hub/resolve-github   (预览：仓库结构/候选入口)
        POST /plugin-hub/install-github   (确认安装)
               ▼
┌─ agent-service ─────────────────────────────────────────────┐
│ plugin-hub/github-search.ts     ← 新增，唯一 GitHub API 面    │
│   searchGithubRepos(q)        GET /search/repositories      │
│   getRepoMetadata(owner,repo) GET /repos/:owner/:name      │
│   getRepoTree(owner,ref)      GET /repos/.../git/trees/:ref │
│   downloadTarball(owner,ref)  codeload tarball 流式落盘      │
│ plugin-hub/github-ref-resolver.ts   ← 新增：ref 解析五种形态 │
│ plugin-hub/github-install.ts        ← 新增：tarball → 分类 → 入库 │
│ 复用：classify-package / skill-meta / plugin-hub-store /       │
│        plugin-runtime-lifecycle / plugin-event-bus            │
└─────────────────────────────────────────────────────────────┘
```

### 2.2 ref 五种形态（输入语法）

`GitHubRef` 统一语法（设计目标：**用户贴 URL 也认**）：

| 形态                         | 例                                   | 解析结果                                    |
| ---------------------------- | ------------------------------------ | ------------------------------------------- |
| `<owner>/<repo>`             | `anthropics/skills`                  | owner=anthropics, repo=skills, ref=默认分支 |
| `<owner>/<repo>@<ref>`       | `puppeteer/puppeteer-mcp@v2`         | 显式 branch/tag/SHA                         |
| `<owner>/<repo>/<subdir>`    | `anthropics/skills/pdf`              | 子目录作为"书"根                            |
| 完整 URL（含 tree/blob/.pr） | `https://github.com/o/r/tree/main/a` | 同上，URL 解析                              |
| `gh:` 前缀强制（可选）       | `gh:owner/repo`                      | 与 npm 同名包歧义消解                       |

解析产物 `ResolveGithubRefResult`（见 §3.1）：`owner / repo / ref / subdir /
installSpec / preview`。**subdir 是一等公民**——大量市场仓库是 monorepo
（如 claude 系 skills 仓库），"书"只对应其中一个子目录。

### 2.3 搜索实现（GitHub 全仓库搜索）

单一入口 `searchGithubRepos(q, {sort, order?, limit})`，对 GitHub
`GET /search/repositories` 做一层薄封装，**把 q 原样透传给 GitHub Search 语法**，
在前端与模型工具的 usage 里教语法，不在后端发明新 DSL：

- `repo:<owner>/<name>`、`topic:mcp`、`language:typescript`、`stars:>100`、
  `pushed:>2026-01-01`、`in:name,description,readme` 都是合法输入。
- 默认（用户只敲关键词时）后端把 q 包一层：
  `(<q>) OR topic:mcp-skill OR topic:mcp-server`，排序按 GitHub `best-match`，
  二选一 `stars-desc / updated-desc` 选项暴露给 UI。
- 返回条目映射 `SearchGithubRepoHit`：fullName / description / stars / pushedAt /
  language / license / topics / openIssues / defaultBranch。
- 限速：匿名 10 req/min 是 GitHub 硬限制。设计按**token 可选**处理：
  `GITHUB_TOKEN` env（agent-service 读）→ 30 req/min + 更高配额；
  无 token 时也能用但降级（403 时返回带 hints 的错误而非静默空）。
- 缓存：`data/` 下 sqlite/JSON LRU（key=q+sort+limit，TTL 5min）避免连续敲键
  打爆限速；复用 image-b64-cache.ts 已有的本地缓存套路。

**「npm 包的 GitHub 源」联动**：命中 npm 搜索时，`package.json.repository.url`
能反查 GitHub 仓库；安装 npm 包时 installNpmPackage 已经拿到
`package.json`（`isLocalPackagePresent` 之后读一次），顺手把
`repository.url` 写进 `McpHubConfig.githubRepo`（新增字段，可空）→ UI 条目
可以一键跳 GitHub 建议"改从 GitHub 装"（拿到 README/docs 更全）。

### 2.4 安装实现（核心：tarball → 本地目录 → 分类）

`installGithubRepo(svc, body)` 流程：

1. **resolve**：URL/owner/repo/ref/subdir 解析。
2. **tarball 下载**：`GET https://codeload.github.com/<owner>/<repo>/tar.gz/refs/heads|tags/<ref>`
   （匿名可用；有 token 时走 `GET /repos/.../tarball`。流式写
   `data/plugins/.incoming/<id>.tar.gz`，node `zlib` + `tar` 流解包到
   `<installPath>/repo/<sha>`。**不用 git**（Windows 单机路径同样成立）。
3. **subdir 裁剪**：把 `<installPath>/repo/<sha>/<subdir>/` 提升为书的根
   （copy 到 `<installPath>/book/` 或直接指向，设计取"copy 一份"避免
   tarball 结构和书结构耦合；目录小、幂等、易清理）。
4. **classify**：existing `classify-package(bookDir)`。skill 里若已有
   `.claude-plugin/plugin.json` / `plugin.json` manifest → 聚合书；
   若多个 skills 子目录 → collectSkillMd 走 `installHostDir` 的聚合逻辑。
5. **写库**：复用 `StoredPluginHubEntry` + `SkillHubConfig`，新增
   `source: 'github'` + `githubRepo`（fullName）+ `githubRef` + `subdir`
   字段（`SkillHubConfig` / `PluginPackageConfig` 各自扩展，均 optional，
   npm/本地条目不受影响）。
6. **mcp 特殊化**：GitHub 仓库若 `hasBinary`（含可执行 entry），
   分类为 mcp 时**不自动**构建启动命令（tarball 不是 npm 包，
   没有 bin resolve），则条目 statusMessage 明确提示
   `"This repo is an MCP server but requires a build step; use npm install for binary MCP packages"`，
   引导用户走 npm 通道。这样避免装了但不能跑的哑条目。
   有 build script 且 `package.json` 可解析时，可选调用现有
   `installNpmPackage`（坑：npm install 也需要网络；该路径**不做**，
   v1 明确"GitHub 通道只装 skill/plugin 书 + 信息型 MCP，二进制一律走 npm"）。
7. **落盘 + emitPluginsUpdated**：与 npm 安装共用。

### 2.5 预览面板（安装前看一眼）

`resolve-github` 返回 `preview`：

- 仓库 README 前 N 字（`GET /repos/.../readme`，Accept: raw）。
- repo 树中 `SKILL.md` 命中列表（`/git/trees?recursive=1`）→ 列出可装 skills。
- 大小 / 默认分支 / 最近 push。
- **选择子目录**：UI 里把树的目录折叠列表（限深度 2-3 供选择）→
  用户点选 subdir 再安装。

这个 preview 直接复用 InstallDialog 已有的"搜索命中 → confirm"两段式交互。

---

## 3. 契约改动（先改 shared-types）

### 3.1 新增类型（`packages/shared-types/src/plugins.ts` 追加，不动既有字段）

```ts
/** GitHub ref 解析结果（resolve-github 预览用） */
export interface ResolveGithubRefRequest {
  ref: string // owner/repo / owner/repo@ref / owner/repo/subdir / 完整 URL
}
export interface GithubRepoPreview {
  fullName: string
  description?: string
  defaultBranch: string
  stars: number
  pushedAt?: string
  language?: string
  license?: string
  topics?: string[]
  readmeB64?: string // 前 32 KB README，b64 传输
  /** 树里的 SKILL.md / skills/ 目录命中（供选书） */
  skillCandidates: Array<{ dir: string; skillMd: string; name?: string; description?: string }>
  /** 树的目录列表（深度截断，供子目录选择） */
  subdirs: Array<{ dir: string; hasSkills?: boolean }>
}
export interface ResolveGithubRefResult {
  owner: string
  repo: string
  ref?: string
  subdir?: string
  installSpec: string // 规范化后的 owner/repo[@ref][/subdir]
  preview?: GithubRepoPreview
}

/** GitHub 仓库搜索 */
export interface SearchGithubRepoHit {
  fullName: string
  description?: string
  stars: number
  pushedAt?: string
  language?: string
  topics?: string[]
  defaultBranch: string
  license?: string
}
export interface SearchGithubRequest {
  q: string
  sort?: 'best-match' | 'stars' | 'updated'
  limit?: number // 默认 10，最大 30
}
export interface SearchGithubResult {
  query: string
  hits: SearchGithubRepoHit[]
  /** false 时提醒配 GITHUB_TOKEN 提升限速 */
  rateLimited?: boolean
}

/** install 请求：与 InstallPluginRefRequest 同 shape 换 ref 语义 */
export interface InstallGithubRequest {
  ref: string
  name?: string
  subdir?: string // 可空；有则覆盖 ref 内已有 subdir
  version?: string // = ref（tag/branch/SHA）
  env?: Record<string, string>
  description?: string
}
```

### 3.2 既有类型扩展（全部 optional，不破既有 JSON）

- `McpHubConfig.installSource` 已有 `'github'`，值扩展含义：从 GitHub tarball 安装。
- `McpHubConfig` / `SkillHubConfig` / `PluginPackageConfig` 增加
  `githubRepo?: string`、`githubRef?: string`、`subdir?: string`。
- `PluginDiscoveryHit.source`：`'installed' | 'npm' | 'github'`。
- `SearchPluginRefRequest` **不动**；另起 `SearchGithubRequest`（API 分离，前端
  两个 tab 并行发请求合并结果，避免一个接口语义混装两类 ref）。

---

## 4. 后端实现落点（全部新文件，不动存量文件逻辑）

按 `AGENTS.md` 命名规则，plugin-hub 域内：

```
services/agent-service/src/business/plugin-hub/
  github-search.ts          # 全部 GitHub REST/codeload 交互 + 5min 缓存
  github-ref-resolver.ts    # 五形态 ref 解析（throw 或返回）
  github-install.ts         # tarball 流 → temp → subdir → classify → StoredPluginHubEntry
```

controller 追加三个路由（`plugin-hub.controller.ts`）：

```
POST /plugin-hub/search-github   → hub.searchGithub(body)
POST /plugin-hub/resolve-github  → hub.resolveGithub(body)
POST /plugin-hub/install-github  → hub.installFromGithub(body)
```

model 自主市场：`search-plugins.tool.ts` 的 `plugin::search` 增加
`source: 'github'` 参数（默认 npm+installed 合并行为不变，显式传
`source:'github'` 才走 GitHub），`discoverPlugins` 加第三类 source 并按
skill/subdir 粒度输出。**不改变默认行为**。

gateway 转发：`agent-proxy.controller.ts` 加三个 forward
（与已有 `plugin-hub/search-ref` 同模板，几行改动）。

`env`：新增可选 `GITHUB_TOKEN`（agent-service `.env`，文档注明匿名限速）。
读走 `config/config.ts` 既有模式。

### 4.1 失败模式与降级

| 场景                        | 行为                                                                      |
| --------------------------- | ------------------------------------------------------------------------- |
| 无 token + 限速 403         | 返回 `rateLimited: true` + 提示文案；前端显示"配 GITHUB_TOKEN 可提升限速" |
| 下载 tarball 中断           | 用 `.incoming` 临时目录，失败清理，不留半截条目                           |
| 仓库无 SKILL.md / 无 mcp    | classify 落到 `plugin`（聚合信息型条目，可展示 readme，无工具）           |
| subdir 不存在               | resolve 时就报错（现在就校验，不留到 install）                            |
| 私有仓库                    | 无 token 直接 404（GitHub 故意 404）；有 token 走 token 下载              |
| 巨型仓库（>100 MB tarball） | tarball 流式落盘 + 大小上限（默认 200 MB，env 可调                        |

安全基线（沿用现有信任模型）：

- GitHub 内容是**不受信代码**。安装后 skill 只被当作「文档/知识」读取
  （skill-meta 只读 SKILL.md frontmatter）——保持这个定位，不因为是
  GitHub 而放宽。**skill 目录里的脚本/代码不执行**（这是现有 skill 语义）。
- mcp 二进制不自动构建（见 §2.4 第 6 点），防止 tarball 里隐藏任意构建时执行。
- 聚合书里的 `plugin.json` 只读 manifest 字段，不 eval。

---

## 5. 前端实现落点

`web/src/components/plugins/`：

- `InstallDialog.tsx`：modeBtn 加第三个 `gh`（'GitHub 安装'）tab。
  复用现有防抖搜索逻辑，换成 `api.pluginHub.searchGithub`。
  命中卡片显示 stars / pushedAt / language，点击 → resolve-github
  预览（readme 摘要 + skillCandidates 列表 + subdirs 选择）。
  确认 → install-github，成功后与 npm 安装共用"安装完成"反馈。
- `GitHubSearchPanel.tsx`（新组件，~200 行）：搜索 + 命中列表 + 预览,
  从 InstallDialog 抽出以便复用（SettingsPage 将来也许想接）。
- `pluginConstants.ts` / `pluginUtils.ts`：新增 GitHub 卡片样式常量。

状态压力大时把 GitHub tab 的状态放 `useState`（现有守则里 zustand 不强制
一切），只把「最近一次安装成功」通过现有 `emitPluginsUpdated` → React Query
失效链路走，不新增 store。

---

## 6. 测试计划

新增测试文件（与被测模块同目录，项目惯例）：

```
github-ref-resolver.test.ts   # 五形态解析 / URL 变体 / 非法输入
github-install.test.ts        # 本地构造 tar fixtures → 流解包 → subdir → classify
github-search.test.ts         # mock fetch：q 包装、缓存命中、403 rateLimited
```

`npm-search.test.ts` 已有 mock 模式可直接照抄（`fetch` 注入）。

集成验证（start:local 8787）：

1. 搜 `topic:mcp-server` → 命中列表有 stars 排序。
2. 装 `anthropics/skills`（无 subdir）→ 生成多个 skill 子条目（一本书多 skill）。
3. 装 `anthropics/skills/pdf`（带 subdir）→ 单 skill 条目。
4. 附带 npm 装一个带 repository.url 的 npm MCP 包 → McpHubConfig.githubRepo 有值。
5. 模型侧：跑一条对话，让模型 `plugin::search` q=xxx source=github，
   验证回喂 hit 列表、loadRef 路径可用。

---

## 7. 影响面（codemap 视角）

**新增**：3 个 plugin-hub 业务文件、1 个前端组件、3 个测试文件。
**修改**（行数都不大）：

- `packages/shared-types/src/plugins.ts`：追加类型 + 3 个 optional 字段
  ← 影响所有引它的包（agent-service / gateway / web / tui），都是
  类型级 additive，无运行时行为变化。
- `services/agent-service/src/api/plugin-hub.controller.ts`：+3 路由。
- `services/gateway/src/api/agent-proxy.controller.ts`：+3 forward。
- `services/agent-service/src/business/plugin-hub/plugin-hub.service.ts`：
  +3 方法（searchGithub / resolveGithub / installFromGithub）。
- `services/agent-service/src/business/plugin-hub/plugin-hub-install.ts`：
  discoverPlugins 加第三源（默认行为不变）。
- `services/agent-service/src/business/tools/search-plugins.tool.ts`：
  inputSchema 加 `source` 枚举。
- `web/src/components/plugins/InstallDialog.tsx`：加 tab。

**不动**：plugin-hub-store / tool-registry / tool-executor / MCP client /
classify-package 内部 / npm-search 内部 / TUI 一切。

回滚：三张新 POST 路由各自独立，关掉前端 GitHub tab 即功能下线；
契约字段全 optional，JSON 旧数据无迁移。

---

## 8. 里程碑拆分（建议实施顺序，每步可独立合入）

1. **契约 + GitHub 搜索 API**：shared-types 追加类型 + github-search.ts +
   search-github 路由 + 前端搜索 tab。搜索先不装，交付"能搜"。
2. **安装通道**：github-ref-resolver + github-install + install-github /
   resolve-github 路由 + InstallDialog 预览安装。交付"能装 skill/plugin 书"。
3. **模型自主 + npm 联动**（已实现，见 8.2）：plugin::search 的 source 参数 +
   discoverPlugins 第三源 + npm package.json.repository.url 反写 githubRepo。
4. **ClawHub 安装通道**（已实现，见 8.3）：resolve-clawhub 预览 + install-clawhub
   ZIP 安装 + 前端「ClawHub 安装」tab + 模型工具 `source=clawhub`。
5. （可选后续）mcp-with-build 通道评估：是否给 GitHub mcp 仓库做
   npm-install-from-github-repo（把 GitHub 作为 npm 安装的 ref 形式），
   单独计划。

每步完成后跑 `pnpm --filter @waw/agent-service test` 相关文件 + 8787 手测。

### 8.1 实施记录（2026-11-03）

- **搜索**合并为单入口 `POST /plugin-hub/market/search`（不是每源一条路由），
  四源并行、单源失败进 `errors`、GitHub 匿名限速标 `rateLimited`。
- **安装**为 `POST /plugin-hub/resolve-github`（预览）+ `POST /plugin-hub/install-github`，
  前端 `InstallDialog` 新增「GitHub 安装」tab；市场里的 GitHub 命中点击直达预览。
- **ref 规范**：`owner/repo`、`owner/repo[/subdir][@ref]`、完整 GitHub URL、
  `gh:` 前缀。子目录在前、ref 在后（ref 可含 `/`，如 `feature/x`）。
  完整 URL 的 `tree/<ref>/<subdir>` 按首段取 ref；分支名含 `/` 时用 `version` 覆盖。
- **安装实现**：codeload tarball 流式下载（`tar.x`，拒绝符号链接/绝对路径/`..`，
  200 MB 上限，120 s 超时）→ 取唯一顶层目录 → 裁剪 subdir → `classify-package`。
  纯 MCP 仓库（需要构建/启动命令）明确报错并引导走 npm；安装不执行仓库内任何脚本。
- **登记**：`SkillHubConfig{ source:'github', githubRepo, githubRef, subdir, files }`，
  skill 展示名/描述优先取 `SKILL.md` frontmatter（`skill-meta` 现支持 YAML
  `>` / `|` 块），其次 plugin manifest / 目录名。
- **清理**：`removeLocalInstall` 只删除插件安装根内的目录；卸载 skill/plugin 书时
  一并清理 `data/plugins/<id>`（此前仅 MCP 清理）。
- **已知限制**：预览只读取前 8 个 `SKILL.md` 的 frontmatter（其余候选仅显示路径）；
  预览与安装都依赖 GitHub 匿名配额，配置 `GITHUB_TOKEN` 可提升。

### 8.2 里程碑 3 实施记录（2026-11-03）

- **模型自主搜索**：`plugin::search` 新增 `source: 'auto' | 'npm' | 'github'`
  （默认 `auto`，行为与之前完全一致）。`source=github` 时 `discoverPlugins`
  改为「已安装 + GitHub 仓库」，不再请求 npm；命中带 `installRef`（owner/repo）、
  `repoUrl`、`stars`，限速时返回 `rateLimited` 而非抛错。
  GitHub 发现用**相关度排序**而非 star 排序（star 排序会让 awesome-list 霸榜）。
- **模型自主安装**：`plugin::install` 的 `ref` 支持 GitHub 引用并自动判定——
  `gh:` / 完整 URL / 含 `/` 且不以 `@` 开头 → `installGithub`；`@scope/pkg` 与
  普通包名仍走 npm。新增可选 `source: 'auto' | 'npm' | 'github'` 与 `subdir`。
  安装结果摘要补 `githubRepo / githubRef / subdir`。
- **npm 仓库溯源**：`npm-repository.ts` 读取本地安装包的 `package.json.repository`，
  归一化 `git+https` / `git://` / `git@` / `github:` / 子路径等写法为 `owner/repo`，
  写入 `McpHubConfig.githubRepo` / `PluginPackageConfig.githubRepo` /
  `SkillHubConfig.githubRepo`（均可选字段，旧 JSON 无需迁移）。
- **UI**：非「书」条目的卡片在元信息行展示 GitHub 仓库标识（tooltip 给出 URL）。
- **验证**：单测覆盖 GitHub 发现（含限速）、npm 不请求、工具参数透传、
  GitHub/npm 安装分流、repository 归一化；8787 环境用 dist 直跑
  `discoverPlugins(source=github)` 验证真实 GitHub 结果。

### 8.3 里程碑 4 实施记录（2026-11-03）

- **契约**：`ClawhubSkillPreview` / `ResolveClawhubRefRequest|Result` /
  `InstallClawhubRequest`；`SkillHubConfig` 增加 `source:'clawhub'`、
  `clawhubRef`、`clawhubVersion`、`clawhubUrl`（均可选，旧 JSON 无需迁移）。
- **ref 规范**：`owner/slug`、`clawhub:owner/slug`、`https://clawhub.ai/owner/skills/slug`；
  两端都做 `[A-Za-z0-9_.-]` 校验，拒绝 `/` 多段与 `..`。
- **下载**：`GET /api/v1/download?slug=&owner=[&version=]`；20 MB 上限、30 s 超时、
  流式累计校验；404 明确提示「ClawHub 上未找到 skill」；非 `zip` / `octet-stream`
  的 content-type 直接拒绝。
- **ZIP 解包**（`zip-archive.ts`，无新增依赖）：只支持 store / deflate，拒绝加密条目、
  符号链接、绝对路径、`..`、重复路径与 ZIP64；条目数 ≤500、单条目 ≤10 MB、
  解压后总计 ≤50 MB，inflate 带 `maxOutputLength`。先解到 `.incoming/<id>` 再
  `rename` 到 `data/plugins/<id>`，失败回滚并清理 `.incoming`。
- **书根**：优先根目录 `SKILL.md`，否则取唯一的 `<dir>/SKILL.md`；只复制书根内文件，
  包内 `skill-card.md` / `_meta.json` 一并保留（版本与发布时间取自 `_meta.json`）。
- **安全**：安装前用搜索接口匹配 `install.reference` 读取 `native.skill.isSuspicious`，
  为 true 时拒绝安装；元数据读取失败不阻断（下载与解包仍受上述约束）。
- **入口**：`POST /plugin-hub/resolve-clawhub`、`POST /plugin-hub/install-clawhub`
  （gateway 同名转发）；`InstallDialog` 新增「ClawHub 安装」tab，市场里的 ClawHub
  命中点击直达预览；卡片元信息行展示 `◎ owner/slug`。
- **模型工具**：`plugin::search` 的 `source` 增加 `clawhub`（已安装 + ClawHub）；
  `plugin::install` 支持 `clawhub:` 前缀 / ClawHub URL / `source:'clawhub'`，
  结果摘要补 `clawhubRef / clawhubVersion / clawhubUrl`。
- **验证**：单测覆盖 ZIP 读取与拒绝路径（穿越/绝对路径/符号链接/重复/超限）、
  ref 解析、预览、安装、可疑拒绝、嵌套书根、工具分流；8787 浏览器实测
  `awspace/pdf` 预览与安装，确认 `data/plugins/<id>` 落盘、卡片 chip 不溢出，
  删除后目录被清理。
