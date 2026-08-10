// agent 运行时入口（LangGraph.js 接入点）
//
// 骨架阶段：占位纯 TS 逻辑，不依赖 @langchain/langgraph（保证可安装可构建）。
// 决策记录在 docs/project-principles.md（选 LangGraph.js）。
// 功能阶段接入时：用 StateGraph 定义 agent 状态机，节点调用 LLM，以 stream 输出；
// 届时在 package.json 加 @langchain/langgraph 依赖并替换本实现。

export interface AgentRunInput {
  input: string
  agentId: string
}

export interface AgentRunOutput {
  tokens: string[] // 占位：把回复切成 token 流，模拟流式
}

/**
 * TODO(2026-08-10): 接入 LangGraph.js StateGraph + LLM 调用。
 * 前置：根 .env 的 LLM_PROVIDER/LLM_API_KEY/LLM_DEFAULT_MODEL 由用户填写。
 */
export async function runAgent(req: AgentRunInput): Promise<AgentRunOutput> {
  const reply = `[agent-skeleton] echo: ${req.input}`
  // 占位流式：按空格切分模拟 token 流
  const tokens = reply.split(' ')
  return { tokens }
}
