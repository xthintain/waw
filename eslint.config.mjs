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
      // 根级工具配置文件（CommonJS/ESM 混合，不参与业务 Lint）
      'commitlint.config.cjs',
      'eslint.config.mjs',
      '.husky/**',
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
  prettier,
)
