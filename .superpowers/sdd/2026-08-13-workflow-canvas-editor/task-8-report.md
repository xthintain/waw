# Task 8 Report: WorkflowCanvasEditor shell

## Status

完成。

## Implemented

- 新增 `WorkflowCanvasEditor`，支持加载 `object_info`、初始化样例/模板 prompt、缺失 UI 时自动布局，并通过 `LiteGraphHost` 展示和编辑。
- 支持校验、保存（create/update）、运行、取消运行、Run 轮询、运行 tones、运行中锁定画布。
- 支持高级 JSON 应用、返回前 dirty confirm、保存后不强制关闭。
- 新增 canvas 模块导出，并在工具栏运行中禁用名称、说明和会话输入。

## Verification

- `pnpm --filter @waw/web typecheck` 通过。

## Concerns

- 本任务未接入 `WorkflowsPage` 路由/入口，按 brief 未修改现有页面和 `WorkflowRunPanel`。
