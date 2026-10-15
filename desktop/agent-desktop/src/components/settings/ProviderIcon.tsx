/** 提供商官方图标（来自 web/public/icons/providers / lobehub 品牌 SVG）。 */

type Props = {
  presetId?: string | null
  name?: string
  size?: number
  className?: string
}

const ICON_BY_BRAND: Record<string, string> = {
  deepseek: '/icons/providers/deepseek.svg',
  openai: '/icons/providers/openai.svg',
  claude: '/icons/providers/claude.svg',
  anthropic: '/icons/providers/anthropic.svg',
  kimi: '/icons/providers/kimi.svg',
  zhipu: '/icons/providers/zhipu.svg',
  minimax: '/icons/providers/minimax.svg',
  doubao: '/icons/providers/doubao.svg',
  siliconflow: '/icons/providers/siliconflow.svg',
  openrouter: '/icons/providers/openrouter.svg',
  vllm: '/icons/providers/vllm.svg',
  sglang: '/icons/providers/sglang.svg',
  custom: '/icons/providers/custom.svg',
}

export function ProviderIcon({ presetId, name = '', size = 28, className }: Props) {
  const brand = resolveBrand(presetId, name)
  const src = ICON_BY_BRAND[brand] ?? ICON_BY_BRAND.custom
  return (
    <span
      className={className ? `provider-icon ${className}` : 'provider-icon'}
      data-brand={brand}
      style={{ width: size, height: size }}
      aria-hidden
    >
      <img src={src} alt="" width={size} height={size} draggable={false} />
    </span>
  )
}

function resolveBrand(presetId: string | null | undefined, name: string): string {
  const id = (presetId ?? '').toLowerCase()
  const n = name.toLowerCase()
  if (id.includes('deepseek') || n.includes('deepseek')) return 'deepseek'
  if (id.includes('openai') || n.includes('openai')) return 'openai'
  if (id.includes('claude') || n.includes('claude')) return 'claude'
  if (id.includes('anthropic') || n.includes('anthropic')) return 'anthropic'
  if (id.includes('kimi') || n.includes('kimi') || n.includes('moonshot')) return 'kimi'
  if (id.includes('zhipu') || id.includes('glm') || n.includes('zhipu') || n.includes('glm')) {
    return 'zhipu'
  }
  if (id.includes('minimax') || n.includes('minimax')) return 'minimax'
  if (id.includes('doubao') || n.includes('doubao') || n.includes('volc')) return 'doubao'
  if (id.includes('silicon') || n.includes('silicon')) return 'siliconflow'
  if (id.includes('openrouter') || n.includes('openrouter')) return 'openrouter'
  if (id.includes('vllm') || n.includes('vllm')) return 'vllm'
  if (id.includes('sglang') || n.includes('sglang')) return 'sglang'
  return 'custom'
}
