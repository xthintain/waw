/** 本地 provider 图标（源自 cc-switch src/icons/extracted，存于 public/icons/providers） */
export const PROVIDER_ICON_IDS = [
  'anthropic',
  'deepseek',
  'doubao',
  'github',
  'githubcopilot',
  'kimi',
  'minimax',
  'openai',
  'openrouter',
  'siliconflow',
  'zhipu',
] as const

export type ProviderIconId = (typeof PROVIDER_ICON_IDS)[number]

const ICON_SET = new Set<string>(PROVIDER_ICON_IDS)

export function hasProviderIcon(icon?: string): icon is ProviderIconId {
  return Boolean(icon?.trim() && ICON_SET.has(icon.trim()))
}

export function getProviderIconUrl(icon?: string): string | undefined {
  const id = icon?.trim()
  if (!id || !ICON_SET.has(id)) return undefined
  return `/icons/providers/${id}.svg`
}

export function resolveProviderVisual(
  name: string,
  icon?: string,
  iconColor?: string,
): { url?: string; fallbackLetter: string; color?: string } {
  return {
    url: getProviderIconUrl(icon),
    fallbackLetter: name.trim().charAt(0).toUpperCase() || '?',
    color: iconColor,
  }
}
