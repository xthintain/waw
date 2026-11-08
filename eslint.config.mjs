// 根 ESLint flat config —— 适用于整个 pnpm workspace（Q12: 严格 Lint）
import eslint from '@eslint/js'
import tseslint from 'typescript-eslint'
import prettier from 'eslint-config-prettier'

export default tseslint.config(
  {
    ignores: [
      '**/dist/**',
      '**/build/**',
      '**/node_modules/**',
      '**/coverage/**',
      '**/.turbo/**',
      // 运行时数据与生成物（已被 .gitignore 忽略，但 eslint 仍会遍历——data/plugins 达数 GB，
      // 不排除会导致 pnpm lint 内存耗尽/长时间挂起）
      '**/data/**',
      '**/generated/**',
      '**/.waw/**',
      '**/.bdynd/**',
      '**/logs/**',
      '**/tmp/**',
      // 根级工具配置文件（CommonJS/ESM 混合，不参与业务 Lint）
      'commitlint.config.cjs',
      'eslint.config.mjs',
      '.husky/**',
      // desktop/vscode 是内嵌的微软 VS Code 源码树（12000+ 文件，自有 lint 配置）。
      // 本仓库规则（no-console / no-explicit-any 等）面向自研代码，套用上游会产出
      // 两万+ 无意义报错，故排除上游；本项目自研的 webAgent 子树（见下方 webAgent 区块）保留。
      //
      // 注意：必须逐层用单星 `*` 忽略再 `!` 反转。flat config 里父目录写成 `/**` 会整树剪枝，
      // 子级的 `!` 无法再反转回来（已实测）。因此这里层层收窄，只放行 webAgent 分支。
      'desktop/vscode/*',
      '!desktop/vscode/src',
      'desktop/vscode/src/*',
      '!desktop/vscode/src/vs',
      'desktop/vscode/src/vs/*',
      '!desktop/vscode/src/vs/platform',
      '!desktop/vscode/src/vs/workbench',
      'desktop/vscode/src/vs/platform/*',
      '!desktop/vscode/src/vs/platform/webAgent',
      '!desktop/vscode/src/vs/platform/agentHost',
      'desktop/vscode/src/vs/workbench/*',
      '!desktop/vscode/src/vs/workbench/contrib',
      'desktop/vscode/src/vs/workbench/contrib/*',
      '!desktop/vscode/src/vs/workbench/contrib/webAgent',
      // agentHost 只保留 node/webAgent*.ts（本项目自研），同样逐层收窄
      'desktop/vscode/src/vs/platform/agentHost/*',
      '!desktop/vscode/src/vs/platform/agentHost/node',
      'desktop/vscode/src/vs/platform/agentHost/node/*',
      '!desktop/vscode/src/vs/platform/agentHost/node/webAgent*.ts',
    ],
  },
  eslint.configs.recommended,
  ...tseslint.configs.recommended,
  {
    rules: {
      // Q12: 禁止裸 console，业务代码用 logger（骨架的 logger 例外见 shared/logger）
      'no-console': 'error',
      'no-var': 'error',
      'prefer-const': 'error',
      '@typescript-eslint/no-explicit-any': 'error',
      '@typescript-eslint/no-unused-vars': [
        'error',
        { argsIgnorePattern: '^_', varsIgnorePattern: '^_' },
      ],
      // 模块间依赖一律用相对路径或包名（含 @waw/* workspace 包），
      // 禁止绝对路径与路径别名（@/ ~/），避免跨环境解析失败。
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            { group: ['/'], message: '禁止绝对路径 import；请用相对路径或包名。' },
            { group: ['@/*', '~/*'], message: '禁止路径别名 import；请用相对路径或包名。' },
            { group: ['[A-Za-z]:/**'], message: '禁止 Windows 绝对路径 import；请用相对路径。' },
          ],
        },
      ],
    },
  },
  {
    // 骨架启动与配置文件允许 console（仅限极少数入口）
    files: ['**/main.ts', '**/config/**/*.ts'],
    rules: { 'no-console': 'off' },
  },
  {
    // CLI / 本地运行时入口：控制台即产品输出
    files: ['packages/dev-runtime/**/*.ts'],
    rules: { 'no-console': 'off' },
  },
  {
    // smoke 脚本与独立工具（.mjs）：Node 环境脚本，控制台即产品输出。
    // 这些文件原先在 Windows 上开发，未被识别为 Node 环境，导致 process/console/fetch
    // 等全局变量全部报 no-undef（并连带 no-console 重复报错）。这里显式声明所需全局，
    // 不引入 globals 依赖（Q71 最少依赖）。
    // `tui/scripts/*.mjs` is the same kind of file one level down (the build's
    // post-steps). The pattern is relative to the config, so the bare
    // `scripts/**` form did not reach it and its `process`/`console` read as
    // undefined globals.
    files: [
      'scripts/**/*.mjs',
      'tools/**/*.mjs',
      'tui/scripts/**/*.mjs',
      'desktop/backend/scripts/**/*.mjs',
      'desktop/agent-desktop/scripts/**/*.mjs',
    ],
    languageOptions: {
      globals: {
        process: 'readonly',
        console: 'readonly',
        fetch: 'readonly',
        crypto: 'readonly',
        URL: 'readonly',
        WebSocket: 'readonly',
        AbortController: 'readonly',
        setTimeout: 'readonly',
        clearTimeout: 'readonly',
        setInterval: 'readonly',
        clearInterval: 'readonly',
      },
    },
    rules: { 'no-console': 'off' },
  },
  {
    // desktop 内嵌 VS Code 中**本项目自研**的 webAgent 代码，纳入本仓库 lint 规则。
    // 上游目录已在顶部 ignores 排除；这里按具体子树精确纳入，避免全树扫描。
    files: [
      'desktop/vscode/src/vs/platform/webAgent/**/*.ts',
      'desktop/vscode/src/vs/workbench/contrib/webAgent/**/*.ts',
      'desktop/vscode/src/vs/platform/agentHost/node/webAgent*.ts',
    ],
    rules: {
      // 该子树为 VS Code 扩展实现，需与上游 API 签名保持一致，放宽两条：
      // 1) 未使用参数常见于实现接口签名；2) 上游 JSON/protocol 边界必须用 any。
      '@typescript-eslint/no-unused-vars': 'off',
      '@typescript-eslint/no-explicit-any': 'off',
    },
  },
  {
    // tui 插件示例 / desktop 插件（.mjs）：由 TUI 宿主在 Node 中加载，控制台即产品输出。
    // 同 scripts/tools 的处理——不声明全局时 process/URL/setTimeout 等会误报 no-undef。
    files: ['tui/plugins-examples/**/*.mjs', 'desktop/agent-desktop/src/plugins/**/*.mjs'],
    languageOptions: {
      globals: {
        process: 'readonly',
        // A plugin is loaded into the Node process, so its globals are Node's —
        // `Buffer` is no less available than `process` is.
        Buffer: 'readonly',
        URL: 'readonly',
        setTimeout: 'readonly',
        clearTimeout: 'readonly',
        setInterval: 'readonly',
        clearInterval: 'readonly',
        // The desktop plugin's UI half runs in the browser (capabilities split).
        window: 'readonly',
        document: 'readonly',
        localStorage: 'readonly',
        CustomEvent: 'readonly',
        // Image/canvas/navigator are browser-only, reached from the
        // caps.ui/extras branch; declaring them keeps the file honest instead
        // of scattering globalThis lookups.
        Image: 'readonly',
        navigator: 'readonly',
        DOMException: 'readonly',
      },
    },
    rules: { 'no-console': 'off' },
  },
  prettier,
)
