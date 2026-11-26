# 壁纸插件 · 设计与实现

`src/plugins/wallpaper.plugin.mjs`：agent-desktop 的聊天区壁纸工作室。本文定目标、交互、数据与失败模式；契约扩展同步在 `design/plugin-interfaces.md`。

## 1. 目标与非目标

**目标**

- 开箱即用：13 张离线壁纸，不依赖网络、不下载资源。
- 本地图片：用户导入自己的照片，设备内处理与保存，不上传。
- 轮换：5 分钟 – 每天，窗口可见时才换，重启后接着算。
- 主题：12 套「壁纸 + 字体 + UI」组合（亮色系 9 / 深色系 3），其中 6 套专为白底/高调照片调校；每张壁纸、每个栏目（浅色/深色/我的图片）或全局默认都能绑定主题，按 `image > column > default > glass` 解析。
- 全部入口可用：侧栏图标、`Ctrl+Alt+W`、命令栏、设置栏目、`/wallpaper`。
- 零宿主特判：只用插件契约；实现中新增的通用能力（overlay `size`、`open/close`、`settingsSection.onChange`、背景动效/平铺）对其它插件同样可用。

**非目标**

- 不做在线图片源（隐私、跟踪像素、离线可用性）。
- 不做视频/GIF 壁纸（解码与功耗）。
- 不做第二层预览弹窗；预览就在画廊浮层内。
- 不新增顶层设置导航项；壁纸节在「插件」分组下。
- 不让 host 进程切换背景（背景是浏览器状态；host 半为空载）。

## 2. 目录（14 张：13 张离线 SVG + 1 张随包照片）

| 分组 | id                                                                                                   | 名称                                                              |
| ---- | ---------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------- |
| 浅色 | `gothic-rose` `aurora` `dawn` `mist` `mint` `lilac` `sand` `paper` `topo` `bokeh` `circuit` `ripple` | 哥特蔷薇 极光 晨光 薄雾 薄荷 丁香 沙丘 纸纹 等高线 光斑 电路 涟漪 |
| 深色 | `dusk` `noir`                                                                                        | 暮色 夜幕                                                         |

除 `gothic-rose` 外每张由 `wallpaper-catalog.ts` 生成 SVG 字符串，编码为 `data:image/svg+xml,`。无外部引用、无脚本；测试断言 id/名称唯一、编码后不含 `#`/`"`/`<`。`gothic-rose` 是唯一随包照片，放在 `public/wallpapers/`（全图 + 480px 缩略图），用站点相对路径引用，避免占满 localStorage 配额。聊天区叠白遮罩，浅色系占多数；深色系适合「更清晰」档。

## 3. 入口

1. 侧栏 `.acts` 第三个图标（打开/创建之后），`aria-label="壁纸"`。
2. `Ctrl+Alt+W`（命令 `wallpaper.gallery`）。
3. 命令栏「壁纸」组：打开画廊 / 下一张 / 随机一张 / 开-关轮换 / 清除背景。
4. 设置 → 插件 → 壁纸：字段 + 主题条（12 套主题卡，按亮色系/深色系分组 + 默认主题 + 清除绑定）+ 三栏图库（逐卡/逐栏主题选择器，下拉按 `optgroup` 分组）。
5. `/wallpaper [list|next|random|clear|rotate on|off|theme list|<id>|none|inherit|<id|名称>]`。

## 4. 架构

```
wallpaper.plugin.mjs   host 空载；浏览器分支：动态 import 下列模块，注册背景/命令/斜杠/设置，跑轮换
wallpaper-catalog.ts   纯数据：SVG 生成、分组、next/random 纯函数（Node 可测）
wallpaper-store.ts     localStorage：设置、本地图片、轮换状态、主题绑定（可注入 storage，Node 可测）
wallpaper-image.ts     导入管线：MIME/体积/像素上限 → 白底 canvas → JPEG 质量阶梯 + 480×300 缩略图
wallpaper-theme-shared.ts 主题类型 + 三套字体栈（CJK 无衬线/衬线/等宽）
wallpaper-theme-dark.ts / -light-warm.ts / -light-cool.ts / -gothic.ts 12 套主题数据，按族拆分，单文件 < 600 行
wallpaper-theme-data.ts 目录装配：THEMES / THEME_IDS / DEFAULT_THEME_ID / themeById
wallpaper-themes.ts    绑定模型：优先级、校验、归一化、修剪（纯函数，Node 可测）
wallpaper-theme-css.ts 四张样式表生成器 + 共享图片变量（纯函数，Node 可测）
wallpaper-skin.mjs     运行时换肤：解析当前主题、注入/移除 CSS、2s 兜底轮询；绑定写操作
wallpaper-ui.mjs       纯展示：主题条、壁纸卡（含逐图主题选择器）、栏目头、网格
wallpaper-ui-css.mjs   插件自身视觉层（主题卡网格、下拉外壳、隐藏滚动条）
wallpaper-panels.mjs   有状态面板：画廊浮层与设置内联面板（导入/移除/绑定）
wallpaper-slash.mjs    `/wallpaper` 命令
plugin/background-selection.ts  选择校验 + fit/motion/position 解析（宿主共用）
```

**运行时边界（关键）**：`.plugin.mjs` 顶层必须 Node 安全。host 会以 `capabilities.tools=true, ui=false` 求值同一文件；顶层若静态 import `.ts`/`.tsx`/裸包，host 侧会 `ERR_MODULE_NOT_FOUND` 并标 failed。因此浏览器助手全部在 factory 的 `ui|extras` 分支内 `await import()`。host 分支直接返回 no-op teardown。

**为什么宿主侧没有工具**：壁纸状态在浏览器（localStorage + store），host 进程无法驱动。注册一个只能列目录、不能生效的工具会误导模型，故不注册。

## 5. 数据与存储

| 键                                    | 内容                                                                                                  | 写入方                     |
| ------------------------------------- | ----------------------------------------------------------------------------------------------------- | -------------------------- |
| `waw:plugin:settings:wallpaper`       | `{ rotation, scope, fit, motion, themeChrome, themeBubbles, themeFont, themeSettings }`               | Settings 字段 / 斜杠命令   |
| `waw:plugin:wallpaper:local`          | `LocalWallpaper[]`（含 `dataUrl`、`thumbUrl`）                                                        | 插件                       |
| `waw:plugin:wallpaper:rotation`       | `{ lastAppliedAt, intervalMs }`                                                                       | 插件轮换                   |
| `waw:plugin:wallpaper:theme-bindings` | `{ version, default, groups: { light?, deep?, local? }, images: Record<imageId, themeId \| "none"> }` | 画廊 / 设置面板 / 斜杠命令 |
| `waw:desktop:background`              | 当前选择（`pluginId/imageId/scrim/fit/motion/position`）                                              | 宿主 store                 |

**配额**：单图 ≤ 350,000 字符；最多 4 张；总量 ≤ 1,400,000 字符（≈2.8 MB UTF-16）。WebKitGTK 每 origin 约 5 MB（按 UTF-16 计 ~2.5 M 字符），本应用另有其他键，故留足余量。导入时先校验单图，再校验总量；超限报明确原因。存储不可用（隐私模式）时降级为会话内内存列表，并提示「只在本次会话可见」；`QuotaExceededError` 与其它错误分开报。

**导入管线**

1. 只接受 PNG / JPEG / WebP 静态图；源文件 ≤ 8 MB、边长 ≤ 8192、像素 ≤ 1600 万。
2. `<img>` 解码后画到白底 canvas（JPEG 无 alpha，透明图不会变黑）。
3. 质量/尺寸阶梯：1920@0.80 → 1600@0.74 → 1280@0.68 → 1024@0.60，命中 350k 字符即停。
4. 另存 480×300、q0.65 缩略图；画廊只用缩略图，避免每卡解码原图。
5. 多选串行处理；单张失败不影响其余，错误按文件名汇总在浮层内 `role="alert"`。

## 6. 轮换

- 预设：关 / 5m / 15m / 30m / 1h / 1d；默认关。
- 范围：全部 / 浅色 / 深色 / 我的图片。本地图片无色调，只进「全部」「我的图片」；范围为空时**保留当前壁纸**，不轮换、不清空。
- 调度：单条 `setTimeout` 链，每 15 s 检查一次；`rotation=off` 时不保留任何定时器。窗口隐藏时跳过，`visibilitychange→visible` 与 `focus` 立即补一次（只补一次）。
- 启用且当前无壁纸时立即应用一张；间隔/范围变化重置倒计时。
- 跨窗口：用 Web Locks（`waw:wallpaper-rotation`）选一个 leader；其他窗口通过 `storage` 事件跟随 `waw:desktop:background`。不支持 Web Locks 时退化为各自轮换。
- 轮换应用保留当前 `scrim`，使用设置里的 fit/motion。

## 7. 主题 = 壁纸 + 字体 + UI

主题是一等数据（`wallpaper-theme-data.ts`），不是布尔开关的组合。每套主题同时定义：

- **壁纸处理**：`.desk` 的 fixed 图片叠加层（暗玻璃 / 米白洗色 / 扫描线 / 冷白釉面 / 去色暗角）、标题栏/侧栏/聊天的 tint、面板模糊；
- **字体**：正文 / 标题 / 代码三套字体栈、字号、行高、字重、字距；
- **UI**：主色、强调色、面板与描边、圆角、阴影、代码/引用/工具卡/思考卡配色；
- **设置页皮肤**：深色或浅色、磨砂强度、遮罩、卡片圆角（与 shell 可以不同）。

内置 12 套，主题条与下拉按模式分组：

| 模式  | id          | 名称             | 设计要点                                          |
| ----- | ----------- | ---------------- | ------------------------------------------------- |
| light | `paper`     | 宣纸             | 米白洗色、衬线正文、4–6px 圆角、赭石强调          |
| light | `porcelain` | 青瓷             | 冷白釉面、无衬线正文、22px 大圆角、青绿强调       |
| light | `daylight`  | 日光             | 低不透明度蓝雾、深墨字、细线玻璃面板、衬线标题    |
| light | `blossom`   | 樱雾             | 樱粉薄雾、大圆角、衬线正文 + 无衬线标题、玫瑰强调 |
| light | `meadow`    | 青禾             | 鼠尾草青、扁平细线、300 字重标题、低饱和绿强调    |
| light | `lagoon`    | 潟湖             | 清透湖蓝、无衬线标题、细圆角、青蓝强调            |
| light | `apricot`   | 杏桃             | 暖杏薄雾、大圆角、衬线标题、暖橙强调              |
| light | `rose`      | 哥特蔷薇         | 落日蔷薇照片、黑红礼裙配色、衬线标题、猩红强调    |
| light | `graphite`  | 石墨白           | 中性灰白、方角、单色强调、无额外色偏              |
| dark  | `glass`     | 深色玻璃（默认） | 暗玻璃、蓝紫强调                                  |
| dark  | `terminal`  | 磷光终端         | 扫描线、等宽字、磷光绿                            |
| dark  | `noir`      | 胶片夜           | 去色暗角、高对比、暖白字                          |

**白底图片的亮色系设计**：纯白照片再叠一层高不透明度白洗色，会变成一张白纸，主体和界面都没有边界。`daylight` / `blossom` / `meadow` / `lagoon` / `apricot` / `graphite` 因此改用**低不透明度彩色薄雾**（聊天层 alpha 约 .50–.66）：白底被染成淡蓝/樱粉/鼠尾草/湖蓝/杏色/中性灰，照片主体仍然可见；文字用深墨色保证对比；面板靠半透明白 + 细描边 + 轻阴影与纯白背景区分。它们与 `paper`/`porcelain` 的高不透明度洗色是两种取舍，不互相替代。

每套主题还带一个 `wallpaperId`——点主题卡时「套用主题（含壁纸）」会切到那张自带壁纸，并给这张壁纸写入显式绑定。

**绑定模型**（`wallpaper-themes.ts`）：

```
images[imageId] > groups[light|deep|local] > default > glass
```

- `groups` 对应画廊的三个栏目：浅色组合 / 深色组合 / 我的图片。本地图永远归入 `local`（即使以后带 tone）。
- 键不存在 = 继承下一级；`'none'` = 明确不要主题，到此为止（与继承区分）；未知主题 id 视为不存在并继续回退。
- 每张卡有独立 `<select>`（继承 / 不使用主题 / 11 套主题，按亮色系、深色系 `optgroup` 分组），每个栏目头也有一个；「默认主题」在主题条上。全部即时生效。
- 主题卡与三个下拉都不显示滚动条：主题区是 `auto-fill` 网格（亮色 8 套折成两行），图库与设置面板取消内层滚动，仅保留页面本身的滚轮滚动；插件浮层与设置内容的滚动条轨道用 `scrollbar-width: none` / `::-webkit-scrollbar { width: 0 }` 隐藏。
- 画廊浮层通过 `.desk .modal.plugin-overlay:has(.wp-gallery)` 显式继承当前主题 token（`--ink/--surface/--border/--muted/--accent`），深色主题下不再是一块浅色孤岛；设置页里的插件面板则继承 `.settings-card` 上的同名变量。
- 下拉是插件自绘外壳：`appearance: none` 去掉平台箭头，`▾` 用 `currentColor` 绘制，所以设置页的深色主题下也能跟随主题色；核心的 `ThemeSelect` 菜单被 portal 到 `<body>`，由设置皮肤用 `body:has(.settings-card) .theme-select-menu` 补上主题 surface/border/ink，避免白菜单浮在暗色主题上。
- 绑定存在独立键 `waw:plugin:wallpaper:theme-bindings`，不写进 `waw:plugin:settings:wallpaper`：Settings 页逐字段 read-modify-write 整条设置记录，map 若混在里面会被其他字段的旧快照覆盖。
- 删除本地图时 `pruneBindings` 清掉对应条目；跨窗口导入/删除经 `storage` 事件（`LOCAL_KEY`）刷新 `localIds`；跨窗口改绑定同样即时刷新打开的面板。

四个开关仍是**样式表注入门**，与主题内容正交：开关决定「这张表出不出」，主题决定「表里是什么」。

| 开关            | 默认 | 作用                                                       |
| --------------- | ---- | ---------------------------------------------------------- |
| `themeChrome`   | 开   | 标题栏 / 侧栏 / 聊天外壳 + 壁纸叠加层                      |
| `themeBubbles`  | 开   | 气泡皮肤（所有主题都保持透明，只变对齐、内缩线与轨道强度） |
| `themeFont`     | 开   | 当前主题的字体组合与字号                                   |
| `themeSettings` | 开   | 当前主题的设置弹窗皮肤                                     |

实现要点：

- 图片只画一次（`.desk`，`background-attachment: fixed`），三个面板只提供 tint，避免接缝错位与重复解码；`--waw-wallpaper-image` 只写一次，换主题不重写这个 350k 字符的 data URL。
- `syncTheme` 的缓存 key 是 `imageId|fit|themeId`：图片不变但绑定/默认主题变化时也会重新注入；`'none'` 也在 key 里。
- 优先用 O(1) 的 `builtinToneById` + `localIds` 解析分组，命中缓存后不扫 `allImages()`（后者会构造全部 SVG data URL）。2 s 轮询只做字符串比较。
- `.chat-bg` / `.chat-scrim` 在主题开启时隐藏；主题关闭时恢复 core 层。聊天页的洗色 alpha 跟着设置里的「背景遮罩」缩放（`wallpaper/tint.ts`：更柔和 ×1、平衡 ×0.85、更清晰 ×0.62），因为 core 的遮罩被隐藏后，这个开关仍是「壁纸在聊天页里露多少」的唯一入口。专注模式右侧 `.stage` 用主题的完整洗色、不跟遮罩缩放（diff 与控制台需要最不透明的一档）。
- `color-scheme` 只落在 `.chat-page` 与 `.settings-card`，不放到 `.desk`：否则 HITL / 命令弹窗会变成深底深字。
- 宿主变量（`--surface` / `--muted` / `--think-*`）只声明在 `.nav` / `.chat-page` 上，不提升到 `.desk`。
- 主题弹层里的选择器不使用 DOM id：画廊浮层关闭后仍挂载，设置页同时打开时会出现两套 `GalleryGrid`，id 会冲突。

## 8. 宿主契约扩展（本插件带来的通用能力）

1. `MountRequest.size?: 'sm'|'md'|'lg'` → 浮层宽度 480/640/820；画廊用 `lg`。
2. `PluginApi.open/close(uiId)`；`mount({open:false})` 只登记不展示。画廊只挂载一次，重开不丢状态。
3. `backgrounds.add` 改为按 id upsert；新增 `backgrounds.remove(id)`（删除当前选择时清空）。
4. `BackgroundImage` 增 `motion/position/tileSize/previewUrl`；`BackgroundSelection` 增选择级 `fit/motion/position` 覆盖。
5. 背景渲染改为裁剪容器 + 内层动效层，真正的 tile（repeat + 边长），`prefers-reduced-motion` 取消动画。
6. 选择在宿主层持久化（任意插件都受益）；reducer 与本地读取共用 `normalizeBackground`，未知 scrim 回退 `mid`（不再出现整块白板）。
7. `SettingsField.onChange`：字段持久化后回调，插件可立即重排/重应用。
8. 插件浮层 Esc 由宿主捕获关闭，不再顺带触发「中断运行」。

## 9. 失败与回退

| 场景                     | 行为                                                        |
| ------------------------ | ----------------------------------------------------------- |
| 图片加载失败             | 聊天区回退纯色（不渲染遮罩），卡片仍可见但预览为空          |
| 插件被停用               | 选择保留；`resolveBackground` 为 null；设置页提示来源不可用 |
| 本地存储满               | 导入拒绝并给出「先删除一张或换更小图片」；已有图片不受影响  |
| 存储不可用               | 会话内可用，提示仅在本次会话可见                            |
| 范围为「我的图片」且为空 | 轮换暂停，保留当前壁纸                                      |
| 绑定指向未知主题         | 视为未绑定继续回退（image → column → default → glass）      |
| 显式「不使用主题」       | 移除四张表与图片变量，恢复 core 聊天背景层                  |
| 绑定数据损坏             | 归一化为空绑定，按默认主题渲染，不抛错                      |
| 删除本地图               | 清选择 + 修剪该图绑定；栏目绑定保留                         |
| host 求值                | 空载成功，不标 failed                                       |
| 解码失败/格式不支持      | 单条错误，不写入、不弹窗                                    |

## 10. 测试

`pnpm --dir desktop/agent-desktop test`：

- `wallpaper-catalog.test.ts`：唯一性、SVG data URL 自包含、编码安全、分组、next/random 不重复。
- `wallpaper-store.test.ts`：默认值/损坏值、总量与单图配额、替换、拒绝非图片、配额错误分类、缩略图、轮换状态；主题绑定读写、损坏/未知 id、持久化失败降级、清空。
- `wallpaper-themes.test.ts`：11 套主题唯一且各含壁纸/字体/UI；亮色系 ≥8、深色系 ≥3；六套白底主题的聊天薄雾 alpha < 0.7；四张样式表非空且引用主题 token；fit 映射；`image > group > default` 优先级；`none` 终止链；未知 id 回退；原型污染键与绑定上限；修剪。
- `plugin/background-selection.test.ts`：选择校验、非法 fit/motion/position、tile 锚点、覆盖优先级。
- `plugin/backgrounds.test.ts`：upsert、remove 清选择、URL 白名单（含 `data:text/html`、控制字符）、注销回收。

手工验证：`pnpm --filter @waw/tui host` + `pnpm dev` → 应用壁纸 → 刷新页面恢复 → 导入本地图 → 改 fit/motion 立即生效 → 点主题卡（壁纸+字体+UI 一起换）→ 给单图/栏目/默认分别绑定 → 选「不使用主题」→ 删除当前本地图 → 另一窗口导入/改绑定 → 四个开关逐个关闭 → 停用插件后回退纯色。

## 11. 已知限制

- 图库与导入是 **Vite bundled 插件**能力：助手是 `.ts`，动态 import 只在 bundled 路径下可解析；把本插件复制到 `~/.waw/tui/plugins/` 时浏览器半会失败（host 半仍正常）。这是现有 bundled 插件（remote-agent 的 TSX 导入）同样的限制。
- 本地图片以 base64 明文存于 origin 的 localStorage；同源的其他插件可以读取。UI 已提示，并提供「清空我的图片」。
- 轮换精度为 15 s 检查粒度；系统休眠期间不补发多次。
- 主题依赖 `:has()` / `background-attachment: fixed` / `backdrop-filter`；WebKitGTK 旧版本缺 `backdrop-filter` 时只失去磨砂，不影响可读性。
- 主题仅在本插件的壁纸被选中时存在；core 改选后最多 2 s 轮询延迟才恢复原界面。
- 「组合/栏目」就是画廊的三列（浅色/深色/我的图片），不是用户自定义集合；自定义集合需要新的实体模型，未在本插件内引入。
- 深色/浅色主题的可读性靠各自的洗色层：深色用高不透明度暗玻璃；`paper`/`porcelain` 用高不透明度浅洗色；白底优化六套（`daylight`/`blossom`/`meadow`/`lagoon`/`apricot`/`graphite`）用低不透明度彩色薄雾。设置里的「背景遮罩 更柔和/平衡/更清晰」在主题开启时仍作用于聊天页的洗色 alpha（缩放，不替换主题色相），侧栏、标题栏与专注模式 `.stage` 保持主题原值。
- 主题条里的字体样例使用系统已装字体；缺少某套字体时按栈回退，布局不变。
