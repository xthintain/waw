import { resolveProviderVisual } from '../../lib/provider-icons'

export function ProviderIcon({
  name,
  icon,
  iconColor,
  size = 40,
  large,
  className = '',
}: {
  name: string
  icon?: string
  iconColor?: string
  size?: number
  large?: boolean
  className?: string
}) {
  const px = large ? 48 : size
  const { url, fallbackLetter, color } = resolveProviderVisual(name, icon, iconColor)

  if (url) {
    return (
      <img
        src={url}
        alt=""
        aria-hidden
        title={name}
        className={`shrink-0 rounded-xl object-contain bg-white ring-1 ring-gray-100 ${className}`}
        style={{ width: px, height: px, padding: large ? 6 : 4 }}
        loading="lazy"
        decoding="async"
      />
    )
  }

  return (
    <div
      className={`flex shrink-0 items-center justify-center rounded-xl font-semibold text-white shadow-sm ${className}`}
      style={{
        width: px,
        height: px,
        fontSize: large ? 18 : 14,
        backgroundColor: color ?? '#64748b',
      }}
      title={name}
      aria-hidden
    >
      {fallbackLetter}
    </div>
  )
}
