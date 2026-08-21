# 全局规则每轮注入 + 附件本地路径可见（scaffold feature）

- 分支：`feature/e2b-sandbox-tool`
- 状态：已完成（实现 + 单测 + 回归）
- 策略：全局规则**每轮注入**（用户确认 A）

## 背景

1. 全局规则（AGENTS.md/CLAUDE.md）只在「重生成/压缩」路径注入，普通对话每轮 run 的 system prompt 未接入，模型不知道规则在哪、对话开始也没注入。
2. 附件本地路径不可见：图片只做 OCR 文本、非图片只列元数据，模型拿不到真实文件路径，无法自行读取。

## 方案

### 全局规则每轮注入

- `build-agent-system-prompt.ts`：新增 `agentsMdReminder?: string` 入参，非空则作为「## 全局规则（工作区 AGENTS.md / CLAUDE.md）」段注入（放工作区段后、压缩提醒前）。
- `agent.gateway.ts` executeRun：`buildAgentsMdReminderForWorkspace(execCwd)` 计算后传入。execCwd 即执行根（支持远程 workspace 根）。
- 保留压缩路径的原用法（`compressContextIfNeeded` 的 agentsMdReminder）。

### 附件本地路径暴露

- `enrich-input-for-llm.ts`：
  - `formatImageOcrBlock` 增加 `path=` 属性（materialize 得到的本地路径；失败时回退 findLocalUploadByAttachmentId）。
  - `formatNonImageAttachmentLines` 非图片附件追加 `local_path=`，并提示可用 `fs::read_file`/`shell::exec` 读取。
- 复用现有 `findLocalUploadByAttachmentId`，不新增存储逻辑。

## 测试与验证

- 新增 `buildAgentSystemPrompt` 的 agentsMdReminder 注入单测（非空注入/空不注入）。
- `read-image.test.ts`、`build-agent-system-prompt.test.ts` 全绿。
- 全量：**73 files / 342 tests 全绿**；`tsc`/`eslint`/`prettier`/`nest build` 通过。
- 手动验证：`buildAgentsMdReminderForWorkspace(root)` 能读到当前 CLAUDE.md（len≈6.5k）。

## 影响面

- 改动：agent-service 三个文件（build-agent-system-prompt / agent.gateway / enrich-input-for-llm）+ 测试。
- shared-types / web / gateway / auth：零改动。

## 回滚

- git revert 相关文件即可。
