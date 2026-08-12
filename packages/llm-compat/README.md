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

## 推理强度兼容（`reasoning.ts`）

UI 统一 `off | low | medium | high`，由 `inferReasoningDialect(wire + baseUrl/model)` 选方言后写入上游字段：

| 方言                   | 启用 / 关闭                      | 强度字段                                       |
| ---------------------- | -------------------------------- | ---------------------------------------------- |
| `openai_chat`          | （不传即不强制）                 | `reasoning_effort`                             |
| `openai_chat_deepseek` | `thinking.type`                  | `reasoning_effort`（medium→high，high→max）    |
| `openai_responses`     | `reasoning.effort=none`          | `reasoning.{effort,summary:auto}`              |
| `anthropic_claude`     | `thinking.type=enabled`          | `thinking.budget_tokens`（并去掉 temperature） |
| `anthropic_deepseek`   | `thinking.type`                  | `output_config.effort` + budget                |
| `gemini_native`        | `thinkingConfig.includeThoughts` | `thinkingLevel` / `thinkingBudget`             |

Wire 适配器调用：`applyReasoningToBody({ wireFormat, baseUrl, model }, body, effort)`。
