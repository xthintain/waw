/** First-run starter prompts (design board T0). Shared by EmptyState + the app's up/down picker. */

export interface Starter {
  text: string
  desc: string
}

export const starters: Starter[] = [
  { text: '部署当前服务', desc: 'deploy' },
  { text: '查一下依赖版本', desc: 'inspect' },
  { text: '讲讲这个仓库', desc: 'explain' },
]
