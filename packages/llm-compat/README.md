# @waw/llm-compat

LLM 多供应商兼容层，设计借鉴 [cc-switch](https://github.com/farion1231/cc-switch)（本地克隆：`/home/xthintain/projects/cc-switch`）。

## 来源对照

| 本包模块                   | cc-switch 参考                                                                          |
| -------------------------- | --------------------------------------------------------------------------------------- |
| `types.ts`                 | `src-tauri/src/provider.rs` · `ProviderMeta.apiFormat`                                  |
| `auth.ts`                  | `src-tauri/src/proxy/providers/auth.rs`                                                 |
| `endpoint.ts`              | `src-tauri/src/proxy/providers/claude.rs` · `rewrite_claude_transform_endpoint`         |
| `presets.ts`               | `src/config/claudeProviderPresets.ts`（精选子集，经 `preset-from-cc-switch.ts` 归一化） |
| `wire/openai-chat.ts`      | 本 agent 原生 OpenAI Chat Completions                                                   |
| `wire/openai-responses.ts` | `src-tauri/src/proxy/providers/streaming_responses.rs`（精简 TS 版）                    |

## Wire 格式

- **openai_chat**：`/v1/chat/completions`（默认，OpenAI / DeepSeek Chat / 硅基流动等）
- **anthropic_messages**：`/v1/messages`（Kimi / DeepSeek Anthropic 兼容 / GLM 等）
- **openai_responses**：`/v1/responses`（OpenAI Responses API、Copilot 等）
- **gemini_native**：预留，后续按 cc-switch `transform_gemini.rs` 补齐

## DSML 兼容（提供商开关 `dsmlCompat`）

DeepSeek V3.2/V4 可能在正文泄漏 DSML（`<｜DSML｜tool_calls>`）。提供商开启 `dsmlCompat` 后：

- **编码**：`role:tool` 收成 user 侧 `<tool_result>`；历史 assistant `tool_calls` 写入 DSML 正文。不向 system 注入 DSML 调用说明书。
- **解析**：无论开关，SSE 正文里的 DSML 都会收成结构化 `tool_call`，不进入聊天正文。

默认关闭；官方 Chat 多数已走标准 OpenAI `tool_calls`。

## 采样参数

由 `applySamplingToBody` 按是否开启 thinking 写入（effort 未指定则不改 body）：

- **thinking 开**：`temperature=1` + `top_p=0.95`（保持模型推荐分布，不要用 0）。Claude extended thinking 除外（上游禁止 temperature）。
- **thinking 关**：显式 `temperature` 0–0.2（不传会落到上游 1.0）。OCR 仍走独立客户端，固定 `temperature=0` + 关 thinking。

## 推理强度兼容（`reasoning.ts`）

UI 统一 `off | low | medium | high`，由 `inferReasoningDialect(wire + presetId/baseUrl/model)` 选方言后写入上游字段：

| 方言                   | 启用 / 关闭                                           | 强度字段                                                 |
| ---------------------- | ----------------------------------------------------- | -------------------------------------------------------- |
| `openai_chat`          | （不传即不强制）                                      | `reasoning_effort`                                       |
| `openai_chat_deepseek` | `thinking.type`（仅官方 host）                        | `reasoning_effort`（medium→high，high→max）              |
| `openai_chat_sglang`   | DeepSeek→`thinking`；Qwen→`enable_thinking`（二选一） | bool；**preset sglang/vllm** 或 LAN/host 含 sglang\|vllm |
| `openai_responses`     | `reasoning.effort=none`                               | `reasoning.{effort,summary:auto}`                        |
| `anthropic_claude`     | `thinking.type=enabled`                               | `thinking.budget_tokens`（并去掉 temperature）           |
| `anthropic_deepseek`   | `thinking.type`（仅官方 host）                        | `output_config.effort` + budget                          |
| `gemini_native`        | `thinkingConfig.includeThoughts`                      | `thinkingLevel` / `thinkingBudget`                       |

官方 DeepSeek 方言仅认 host（`deepseek.com` / `siliconflow`）。自托管优先认 **`presetId`（sglang/vllm）**，其次内网 IP / URL 关键字。`off` 必须原样下发。

另：`probe.ts` 提供上游 `/models` 拉取与健康检查；预设含 **vLLM** / **SGLang**。

## SSE debug 库

上游 chat/messages/responses 的**完整 SSE**（加脱敏后的请求体）默认落到 `/tmp/waw-sse-debug/<id>/`，只保留最近 **30 分钟**。

- `response.sse`：原始事件流
- `request.json`：发给上游的 body（`apiKey` / `authorization` 等已脱敏）
- `meta.json`：url / model / wire / 起止时间 / 字节数

测试默认关闭。生产可用 `LLM_SSE_DEBUG=0` 关掉；`LLM_SSE_DEBUG_DIR` / `LLM_SSE_DEBUG_TTL_MS` 可改目录和窗口。

Wire 适配器调用：`applyReasoningToBody({ wireFormat, baseUrl, model, presetId }, body, effort)`。
