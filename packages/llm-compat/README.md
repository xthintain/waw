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

DeepSeek V3.2/V4 原生工具调用使用 DSML（`<｜DSML｜tool_calls>`）。提供商开启后：

- **编码**：system 注入 Tools/DSML 说明；`role:tool` 收成 user 侧 `<tool_result>`；历史 assistant `tool_calls` 写入 DSML 正文。
- **解析**：SSE 正文里的 DSML（单/双全角杠、`function_calls` 外壳）收成结构化 `tool_call`，不进入聊天正文。

默认关闭；官方 Chat 多数已走标准 OpenAI `tool_calls`。

## 采样参数

所有 wire（openai_chat / anthropic_messages / openai_responses）**不写 temperature** 等采样覆盖字段，一律使用官方或提供商服务端默认。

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

Wire 适配器调用：`applyReasoningToBody({ wireFormat, baseUrl, model, presetId }, body, effort)`。
