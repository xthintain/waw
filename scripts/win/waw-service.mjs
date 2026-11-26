// WAW Windows 单机服务入口（无第三方依赖）：
//   1. 拉起 gateway(3000) / agent-service(3001) / auth-service(3002) 三个 dist 进程，崩溃自动重启
//   2. 在 8080 端口托管 web/dist 静态资源（SPA fallback）
//   3. 反代 /api → 127.0.0.1:3000，/agent（含 WebSocket）→ 127.0.0.1:3001，与 vite dev proxy 行为一致
// 由 scripts/win/run-hidden.vbs 无窗口启动，计划任务 WAW-Agent-Stack 登录时自启。
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { decodeRequestPath, resolveStaticFile } from './static-path.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const LOG_DIR = path.join(ROOT, 'logs', 'win');
const WEB_DIST = path.join(ROOT, 'web', 'dist');
const WEB_PORT = Number(process.env.WAW_WEB_PORT || 8080);

fs.mkdirSync(LOG_DIR, { recursive: true });
fs.writeFileSync(path.join(LOG_DIR, 'waw-service.pid'), String(process.pid));

// ---- 加载根 .env（极简 KEY=VALUE 解析，等价于 systemd EnvironmentFile=-<root>/.env）----
function loadDotEnv(file) {
  const env = {};
  if (!fs.existsSync(file)) return env;
  for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/);
    if (!m || line.trimStart().startsWith('#')) continue;
    env[m[1]] = m[2].replace(/^["']|["']$/g, '');
  }
  return env;
}
const DOTENV = loadDotEnv(path.join(ROOT, '.env'));

function databaseUrlFor(schema) {
  const existing = DOTENV.DATABASE_URL?.trim();
  if (existing) {
    if (/[?&]schema=/.test(existing)) {
      return existing.replace(/([?&])schema=[^&]*/, `$1schema=${schema}`);
    }
    return `${existing}${existing.includes('?') ? '&' : '?'}schema=${schema}`;
  }
  const user = DOTENV.POSTGRES_USER || 'agent_workspace';
  const pass = DOTENV.POSTGRES_PASSWORD || 'change-me';
  const host = DOTENV.POSTGRES_HOST || 'localhost';
  const port = DOTENV.POSTGRES_PORT || '5432';
  const db = DOTENV.POSTGRES_DB || 'agent_workspace';
  return `postgresql://${user}:${pass}@${host}:${port}/${db}?schema=${schema}`;
}

// ---- 子进程监督：崩溃指数退避重启，稳定运行 60s 后重置退避 ----
const SERVICES = [
  {
    name: 'gateway',
    dir: path.join(ROOT, 'services', 'gateway'),
    env: {
      PORT: '3000',
      AGENT_SERVICE_URL: 'http://127.0.0.1:3001',
      AUTH_SERVICE_URL: 'http://127.0.0.1:3002',
    },
  },
  {
    name: 'agent-service',
    dir: path.join(ROOT, 'services', 'agent-service'),
    env: { PORT: '3001', DATABASE_URL: databaseUrlFor('waw') },
  },
  {
    name: 'auth-service',
    dir: path.join(ROOT, 'services', 'auth-service'),
    env: { PORT: '3002', DATABASE_URL: databaseUrlFor('auth') },
  },
];

const children = new Map();
let stopping = false;

function startService(svc) {
  const logFd = fs.openSync(path.join(LOG_DIR, `${svc.name}.log`), 'a');
  const child = spawn(process.execPath, [path.join(svc.dir, 'dist', 'main.js')], {
    cwd: svc.dir,
    env: { ...process.env, ...DOTENV, NODE_ENV: 'production', ...svc.env },
    stdio: ['ignore', logFd, logFd],
    windowsHide: true,
  });
  const state = children.get(svc.name) ?? { delay: 2000, startedAt: 0 };
  state.proc = child;
  state.startedAt = Date.now();
  children.set(svc.name, state);
  child.on('exit', (code) => {
    fs.closeSync(logFd);
    if (stopping) return;
    if (Date.now() - state.startedAt > 60_000) state.delay = 2000;
    log(`[supervisor] ${svc.name} exited (code=${code}), restart in ${state.delay}ms`);
    setTimeout(() => !stopping && startService(svc), state.delay);
    state.delay = Math.min(state.delay * 2, 30_000);
  });
}

function log(msg) {
  const line = `${new Date().toISOString()} ${msg}\n`;
  fs.appendFileSync(path.join(LOG_DIR, 'supervisor.log'), line);
}

for (const svc of SERVICES) startService(svc);

// ---- 反向代理（/api、/agent），无依赖手写 ----
function proxyHttp(req, res, port) {
  const up = http.request(
    {
      host: '127.0.0.1',
      port,
      path: req.url,
      method: req.method,
      headers: { ...req.headers, host: `127.0.0.1:${port}` },
    },
    (upRes) => {
      res.writeHead(upRes.statusCode ?? 502, upRes.headers);
      upRes.pipe(res);
    },
  );
  up.on('error', () => {
    if (!res.headersSent) res.writeHead(502, { 'content-type': 'text/plain' });
    res.end('Bad Gateway');
  });
  req.pipe(up);
}

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript',
  '.css': 'text/css',
  '.json': 'application/json',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.map': 'application/json',
  '.txt': 'text/plain',
  '.webmanifest': 'application/manifest+json',
};

function sendPlain(res, status, body) {
  if (res.headersSent) {
    res.destroy();
    return;
  }
  res.writeHead(status, { 'content-type': 'text/plain; charset=utf-8' });
  res.end(body);
}

function serveStatic(req, res) {
  const pathname = decodeRequestPath(req.url);
  if (pathname === null) {
    sendPlain(res, 400, 'Bad Request');
    return;
  }
  const resolved = resolveStaticFile(WEB_DIST, pathname);
  if (resolved === null) {
    sendPlain(res, 403, 'Forbidden');
    return;
  }
  let file = resolved;
  try {
    if (!fs.existsSync(file) || fs.statSync(file).isDirectory()) {
      file = path.join(WEB_DIST, 'index.html'); // SPA fallback
    }
  } catch {
    file = path.join(WEB_DIST, 'index.html');
  }
  const stream = fs.createReadStream(file);
  // A missing/unreadable file or a client reset must not be an unhandled
  // 'error' event: it would take down the only entry process.
  stream.on('error', () => {
    if (!res.headersSent) sendPlain(res, 404, 'Not Found');
    else res.destroy();
  });
  stream.once('open', () => {
    if (res.headersSent || res.destroyed) {
      stream.destroy();
      return;
    }
    res.writeHead(200, { 'content-type': MIME[path.extname(file)] ?? 'application/octet-stream' });
    stream.pipe(res);
  });
  res.on('close', () => stream.destroy());
}

const server = http.createServer((req, res) => {
  if (req.url.startsWith('/api')) return proxyHttp(req, res, 3000);
  if (req.url.startsWith('/agent')) return proxyHttp(req, res, 3001);
  serveStatic(req, res);
});

server.on('upgrade', (req, socket, head) => {
  if (!req.url.startsWith('/agent')) return socket.destroy();
  const upstream = net.connect(3001, '127.0.0.1', () => {
    const headers = Object.entries(req.headers)
      .map(([k, v]) => `${k}: ${v}`)
      .join('\r\n');
    upstream.write(`${req.method} ${req.url} HTTP/${req.httpVersion}\r\n${headers}\r\n\r\n`);
    if (head?.length) upstream.write(head);
    upstream.pipe(socket).pipe(upstream);
  });
  upstream.on('error', () => socket.destroy());
  socket.on('error', () => upstream.destroy());
});

server.on('error', (err) => {
  log(`[supervisor] http server error on :${WEB_PORT}: ${err.message}`);
  shutdown(1);
});
server.listen(WEB_PORT, () => log(`[supervisor] web+proxy listening on :${WEB_PORT}`));

function shutdown(code = 0) {
  stopping = true;
  for (const state of children.values()) state.proc?.kill();
  server.close();
  process.exit(code);
}
process.on('SIGINT', () => shutdown(0));
process.on('SIGTERM', () => shutdown(0));
