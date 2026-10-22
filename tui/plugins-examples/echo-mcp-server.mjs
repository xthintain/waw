/**
 * The MCP server `echo-tools.mjs` brings with it — a REAL child process speaking
 * the real protocol on real pipes, with ZERO dependencies.
 *
 * Why hand-rolled instead of `@modelcontextprotocol/sdk`? Because this file ships
 * into the user's plugin directory (`~/.waw/tui/plugins/`), where node resolves
 * imports by walking UP from the file — and there is no `node_modules` with the
 * SDK anywhere above `~/.waw/tui/plugins`. An SDK-based server would work in the
 * repo and fail the moment a user copied it into place, which is the worst kind
 * of example. MCP over stdio is newline-delimited JSON-RPC, so the whole server
 * is the loop below.
 *
 * It offers three tools, deliberately different in shape:
 *   echo_text    one string argument
 *   count_words  one string argument, computes something
 *   now          no arguments at all
 */
import { stdin, stdout } from 'node:process'

const PROTOCOL_VERSION = '2024-11-05'
const SERVER_INFO = { name: 'echo-tools', version: '1.0.0' }

const TOOLS = [
  {
    name: 'echo_text',
    description: '原样返回给定文本（最小 MCP 工具，用于验证 search → load → call 全链路）。',
    inputSchema: {
      type: 'object',
      properties: { text: { type: 'string', description: '要回显的文本' } },
      required: ['text'],
    },
  },
  {
    name: 'count_words',
    description: '统计文本的词数与字符数（演示有实际计算的工具）。',
    inputSchema: {
      type: 'object',
      properties: { text: { type: 'string', description: '要统计的文本' } },
      required: ['text'],
    },
  },
  {
    name: 'now',
    description: '返回当前本地时间与 ISO 时间戳（演示无参数工具）。',
    inputSchema: { type: 'object', properties: {} },
  },
]

/** Run one tool and return its MCP content blocks. */
function callTool(name, args = {}) {
  if (name === 'echo_text') return text(`echo: ${args.text ?? ''}`)
  if (name === 'count_words') {
    const s = String(args.text ?? '')
    const words = s.trim() ? s.trim().split(/\s+/).length : 0
    return text(`words ${words} · chars ${s.length}`)
  }
  if (name === 'now') {
    const d = new Date()
    return text(`${d.toLocaleString()} · ${d.toISOString()}`)
  }
  throw new Error(`unknown tool: ${name}`)
}

const text = (t) => [{ type: 'text', text: t }]

/** One JSON-RPC response line. Newline-delimited, which is what stdio MCP uses. */
function send(msg) {
  stdout.write(JSON.stringify(msg) + '\n')
}

function handle(req) {
  const { id, method, params } = req
  // Notifications carry no id and expect no reply.
  if (id === undefined) return
  try {
    if (method === 'initialize') {
      return send({
        jsonrpc: '2.0',
        id,
        result: {
          protocolVersion: PROTOCOL_VERSION,
          capabilities: { tools: {} },
          serverInfo: SERVER_INFO,
        },
      })
    }
    if (method === 'tools/list') {
      return send({ jsonrpc: '2.0', id, result: { tools: TOOLS } })
    }
    if (method === 'tools/call') {
      const { name, arguments: args } = params ?? {}
      return send({ jsonrpc: '2.0', id, result: { content: callTool(name, args) } })
    }
    if (method === 'ping') return send({ jsonrpc: '2.0', id, result: {} })
    send({ jsonrpc: '2.0', id, error: { code: -32601, message: `method not found: ${method}` } })
  } catch (err) {
    // A tool that throws is reported per-call, not by dropping the connection:
    // the model still gets an answer it can act on.
    send({ jsonrpc: '2.0', id, result: { content: text(`error: ${err.message}`), isError: true } })
  }
}

let buffer = ''
stdin.setEncoding('utf8')
stdin.on('data', (chunk) => {
  buffer += chunk
  let nl
  while ((nl = buffer.indexOf('\n')) >= 0) {
    const line = buffer.slice(0, nl).trim()
    buffer = buffer.slice(nl + 1)
    if (!line) continue
    try {
      handle(JSON.parse(line))
    } catch {
      // A malformed line is ignored: one bad frame must not kill the server.
    }
  }
})
