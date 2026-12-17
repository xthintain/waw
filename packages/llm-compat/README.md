# @waw/llm-compat

LLM 多供应商兼容层，设计借鉴 [cc-switch](https://github.com/farion1231/cc-switch)。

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
- **gemini_native**：预留（仅类型与推理方言脚手架，无 wire 适配器；`wireFormatSupported` 返回 `false`，运行时会被拒绝）

## 采样参数

由 `applySamplingToBody` 按是否开启 thinking 写入（effort 未指定则不改 body）：

- **thinking 开**：`temperature=1` + `top_p=0.95`（保持模型推荐分布，不要用 0）。Claude extended thinking 除外（上游禁止 temperature）。
- **thinking 关**：显式 `temperature` 0–0.2（不传会落到上游 1.0）。OCR 仍走独立客户端，固定 `temperature=0` + 关 thinking。

## 推理强度兼容（`reasoning.ts`）

UI 统一支持 8 档推理强度：`off | none | minimal | low | medium | high | xhigh | max`（与 `@waw/shared-types` 的 `LLM_REASONING_EFFORTS` 一致；`ultra` 是 `max` 的输入别名），由 `inferReasoningDialect(wire + presetId/baseUrl/model)` 选方言后写入上游字段：

| 方言                   | 启用 / 关闭                                           | 强度字段                                                 |
| ---------------------- | ----------------------------------------------------- | -------------------------------------------------------- |
| `openai_chat`          | （不传即不强制）                                      | `reasoning_effort`                                       |
| `openai_chat_deepseek` | `thinking.type`（仅官方 host）                        | `reasoning_effort`（medium→high，high→max）              |
| `openai_chat_sglang`   | DeepSeek→`thinking`；Qwen→`enable_thinking`（二选一） | bool；**preset sglang/vllm** 或 LAN/host 含 sglang\|vllm |
| `openai_responses`     | `reasoning.effort=none`                               | `reasoning.{effort,summary:auto}`                        |
| `anthropic_claude`     | `thinking.type=enabled`                               | `thinking.budget_tokens`（并去掉 temperature）           |
| `anthropic_deepseek`   | `thinking.type`（仅官方 host）                        | `output_config.effort` + budget                          |

> `gemini_native` 行为**预留**：仅有类型与推理方言脚手架，没有 wire 适配器，`wireFormatSupported` 返回 `false`，选中后运行时会被拒绝；上表未列为可用方言，待后续按 cc-switch `transform_gemini.rs` 补齐。

官方 DeepSeek 方言仅认 host（`deepseek.com` / `siliconflow`）。自托管优先认 **`presetId`（sglang/vllm）**，其次内网 IP / URL 关键字。`off` 必须原样下发。

另：`probe.ts` 提供上游 `/models` 拉取与健康检查；预设含 **vLLM** / **SGLang**。

## SSE debug 库

上游 chat/messages/responses 的**完整 SSE**（加脱敏后的请求体）默认**关闭**；仅在显式设置 `LLM_SSE_DEBUG=1`（或 `WAW_SSE_CAPTURE=1`）时落盘到用户私有目录 `~/.waw/sse-debug/<id>/`（目录 `0700`、文件 `0600`；`LLM_SSE_DEBUG_DIR` 可覆盖目录），只保留最近 **30 分钟**。

- `response.sse`：原始事件流
- `request.json`：发给上游的 body（`apiKey` / `authorization` 等已脱敏）
- `meta.json`：url / model / wire / 起止时间 / 字节数

测试环境默认关闭。生产需要排障时显式开启 `LLM_SSE_DEBUG=1`；`LLM_SSE_DEBUG_DIR` / `LLM_SSE_DEBUG_TTL_MS` 可改目录和窗口。

Wire 适配器调用：`applyReasoningToBody({ wireFormat, baseUrl, model, presetId }, body, effort)`。
