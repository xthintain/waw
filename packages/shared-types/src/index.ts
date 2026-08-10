// 前后端共享契约：agent 流式通信与会话实体。
// monorepo 内直接以 TS 源码作为入口（pnpm workspace 跨包读源码，省构建）。

/** agent 运行向浏览器推送的事件（WebSocket 服务端 → 浏览器） */
export type AgentStreamEvent =
  | { type: 'token'; text: string; requestId: string }
  | { type: 'tool_call'; tool: string; args: unknown; callId: string; requestId: string }
  | { type: 'tool_result'; callId: string; result: unknown; requestId: string }
  | { type: 'human_in_the_loop'; prompt: string; callId: string; requestId: string }
  | { type: 'done'; requestId: string }
  | { type: 'error'; message: string; requestId: string }

/** 浏览器向 agent 发送的控制消息（WebSocket 浏览器 → 服务端，双向价值所在） */
export type AgentControlMessage =
  | { type: 'run'; agentId: string; input: string; sessionId: string }
  | { type: 'interrupt'; requestId: string }
  | { type: 'hitl_response'; callId: string; response: string }

export interface Session {
  id: string
  userId: string
  title: string
  createdAt: string
  updatedAt: string
}

export interface Agent {
  id: string
  userId: string
  name: string
  model: string
  tools: string[]
  createdAt: string
}
