import type { Project, Session, Step } from './types'

export const PROJECTS: Project[] = [
  { id: 'web-agent', name: 'web-agent', kind: 'local', location: '~/gitRepo/web-agent' },
  {
    id: 'edge-worker',
    name: 'edge-worker',
    kind: 'remote',
    location: 'ssh://edge/srv/edge-worker',
  },
]

const loginSession: Session = {
  id: 'login-errors',
  projectId: 'web-agent',
  title: '登录页的错误提示',
  when: '刚才',
  draft: '',
  streamText: '',
  streamFading: false,
  readySurfaces: ['diff', 'browser', 'console', 'model'],
  activeSurface: 'diff',
  slot: {
    key: 'tool-open',
    kind: 'tool',
    title: 'browser::open',
    description: '打开登录页并等待表单渲染',
    running: true,
  },
  messages: [
    {
      id: 'user-login',
      role: 'user',
      text: '把登录页的错误提示改成行内，并在浏览器里核对。',
      tools: [],
    },
    {
      id: 'assistant-login',
      role: 'assistant',
      text: '先改登录表单的错误展示，再打开页面核对控制台。',
      tools: [
        {
          id: 'tool-write',
          name: 'fs::write_file',
          description: '把错误提示从弹层改成字段下方的行内文案',
          status: 'done',
          args: 'path: src/pages/LoginPage.tsx',
          result: '已写入，弹层换成字段下方的文案。',
          surface: 'diff',
        },
        {
          id: 'tool-console',
          name: 'browser::console',
          description: '核对控制台没有新增报错',
          status: 'done',
          args: 'level: error',
          result: '[ok] 0 error，[info] login form mounted',
          surface: 'console',
        },
        {
          id: 'tool-model',
          name: 'model::design',
          description: '把行内错误补进登录页的字段模型',
          status: 'done',
          args: 'field: password',
          result: '已加行内错误节点，登录按钮沿用原样式。',
          surface: 'model',
        },
        {
          id: 'tool-open',
          name: 'browser::open',
          description: '打开登录页并等待表单渲染',
          status: 'running',
          args: 'url: /login',
          result: '页面已打开，错误文案在字段下方。',
          surface: 'browser',
        },
      ],
    },
  ],
}

const settingsSession: Session = {
  id: 'settings-layout',
  projectId: 'web-agent',
  title: '整理设置页',
  when: '昨天',
  draft: '',
  streamText: '',
  streamFading: false,
  readySurfaces: [],
  activeSurface: null,
  slot: null,
  messages: [
    { id: 'user-settings', role: 'user', text: '把设置页分成账号和外观两组。', tools: [] },
    {
      id: 'assistant-settings',
      role: 'assistant',
      text: '已按账号、外观拆开，入口还在原来的位置。',
      tools: [],
    },
  ],
}

const deploySession: Session = {
  id: 'deploy-look',
  projectId: 'edge-worker',
  title: '看一眼部署',
  when: '周一',
  draft: '',
  streamText: '',
  streamFading: false,
  readySurfaces: [],
  activeSurface: null,
  slot: null,
  messages: [
    { id: 'user-deploy', role: 'user', text: '看一下现在的部署。', tools: [] },
    {
      id: 'assistant-deploy',
      role: 'assistant',
      text: '入口在本机 3000，服务在跑。',
      tools: [],
    },
  ],
}

export const SESSIONS: Session[] = [loginSession, settingsSession, deploySession]

export function emptySession(projectId: string, title = '新会话'): Session {
  return {
    id: crypto.randomUUID(),
    projectId,
    title,
    when: '刚才',
    messages: [],
    slot: null,
    streamText: '',
    streamFading: false,
    readySurfaces: [],
    activeSurface: null,
    draft: '',
  }
}

export const DEMO_STEPS: Step[] = [
  { type: 'user', text: '把登录页的错误提示改成行内，并在浏览器里核对。' },
  { type: 'task', text: '先改登录表单的错误展示，再打开页面核对控制台。' },
  { type: 'body', text: '先改登录表单的错误展示，再打开页面核对控制台。' },
  {
    type: 'tool',
    name: 'fs::write_file',
    description: '把错误提示从弹层改成字段下方的行内文案',
    args: 'path: src/pages/LoginPage.tsx',
    result: '已写入，弹层换成字段下方的文案。',
    surface: 'diff',
  },
  {
    type: 'tool',
    name: 'browser::open',
    description: '打开登录页并等待表单渲染',
    args: 'url: /login',
    result: '页面已打开，错误文案在字段下方。',
    surface: 'browser',
  },
  {
    type: 'tool',
    name: 'browser::console',
    description: '核对控制台没有新增报错',
    args: 'level: error',
    result: '[ok] 0 error，[info] login form mounted',
    surface: 'console',
  },
  {
    type: 'tool',
    name: 'model::design',
    description: '把行内错误补进登录页的字段模型',
    args: 'field: password',
    result: '已加行内错误节点，登录按钮沿用原样式。',
    surface: 'model',
  },
]

export function stepsForDraft(text: string): Step[] {
  return [
    { type: 'user', text },
    { type: 'task', text: '先确认要改的位置，再把结果摊到主画面。' },
    { type: 'body', text: '我按你的说法改一处，并把改动留在右侧。' },
    {
      type: 'tool',
      name: 'fs::write_file',
      description: '按刚才的说法更新登录页',
      args: 'path: src/pages/LoginPage.tsx',
      result: '已写入一版修改。',
      surface: 'diff',
    },
    {
      type: 'tool',
      name: 'browser::console',
      description: '核对控制台没有新增报错',
      args: 'level: error',
      result: '[ok] 0 error',
      surface: 'console',
    },
    {
      type: 'tool',
      name: 'model::design',
      description: '把这次改动补进字段模型',
      args: 'field: password',
      result: '已加行内错误节点。',
      surface: 'model',
    },
    {
      type: 'tool',
      name: 'browser::open',
      description: '打开登录页并等待表单渲染',
      args: 'url: /login',
      result: '页面已打开。',
      surface: 'browser',
    },
  ]
}

const TOOL_LABEL: Record<string, string> = {
  'fs::write_file': '写入文件',
  'browser::open': '打开页面',
  'browser::console': '读取控制台',
  'model::design': '模型设计',
}

export function toolLabel(name: string): string {
  return TOOL_LABEL[name] ?? name
}
