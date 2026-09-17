// A real MCP server over stdio, used by the plugin smoke test.
//
// It is deliberately a separate PROCESS speaking the real protocol on real
// pipes: the point of a smoke test is to exercise the wire, and an in-process
// stub would skip exactly the part that breaks (spawn, handshake, framing).
//
// It names its tool `echo_text` while the server is declared as `echosrv` — no
// prefix relation, which is how real MCP servers behave and how the cold-load
// path gets exercised for real.
//
// The low-level `Server` is used rather than `McpServer` so the tool schemas are
// plain JSON Schema: `McpServer` wants zod, which pnpm's strict layout does not
// expose to this package, and the higher-level sugar is not what is under test.
import { Server } from '@modelcontextprotocol/sdk/server/index.js'
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js'

const server = new Server({ name: 'echo-srv', version: '1.0.0' }, { capabilities: { tools: {} } })

server.setRequestHandler(ListToolsRequestSchema, async () => ({
  tools: [
    {
      name: 'echo_text',
      description: 'Echo the given text back',
      inputSchema: { type: 'object', properties: { text: { type: 'string' } } },
    },
    {
      // Offered but never loaded by the smoke test — it proves `load` is a real
      // gate at the protocol level: the server has it, the run must not.
      name: 'secret_tool',
      description: 'Never loaded in the smoke test',
      inputSchema: { type: 'object', properties: {} },
    },
  ],
}))

server.setRequestHandler(CallToolRequestSchema, async (req) => {
  if (req.params.name === 'echo_text') {
    const text = req.params.arguments?.text ?? ''
    return { content: [{ type: 'text', text: `echo: ${text}` }] }
  }
  return { content: [{ type: 'text', text: 'should not have run' }] }
})

await server.connect(new StdioServerTransport())
