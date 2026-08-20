// AuthImage：带 JWT 加载受保护图片资源（如 /api/uploads/:id/content）。
// <img src> 无法携带 Authorization header，直接引用会 401。这里用 fetch + Bearer 下载后转 blob URL。
// 安全：仅对相对 /api 路径生效；不信任外部绝对 URL 的凭据转发；blob 生命周期随组件卸载 revoke。
import { useEffect, useState } from 'react'
import { getAuthToken } from '../services/api'

const API_BASE = import.meta.env.VITE_API_URL ?? '/api'

interface AuthImageProps {
  /** 相对 /api 的路径（如 /uploads/:id/content）或完整 http(s) URL */
  src?: string
  alt?: string
  className?: string
  /** 加载失败时的兜底节点 */
  fallback?: React.ReactNode
  /** 加载中占位节点 */
  placeholder?: React.ReactNode
}

export function AuthImage({ src, alt, className, fallback, placeholder }: AuthImageProps) {
  const [objectUrl, setObjectUrl] = useState<string | null>(null)
  const [failed, setFailed] = useState(false)

  useEffect(() => {
    let cancelled = false
    let url: string | null = null
    setFailed(false)
    setObjectUrl(null)

    async function load() {
      if (!src) return
      // 仅对本服务 API 路径带 token 转发；外部绝对 URL 直接用（不附加凭据，避免泄露）
      if (src.startsWith('/api/') || src.startsWith(API_BASE + '/')) {
        // 本服务受保护资源：带 Bearer 下载后转 blob（避免 <img> 401）
        try {
          const token = getAuthToken()
          const res = await fetch(src, {
            headers: token ? { authorization: `Bearer ${token}` } : {},
          })
          if (!res.ok) throw new Error(`image fetch ${res.status}`)
          const blob = await res.blob()
          if (cancelled) return
          url = URL.createObjectURL(blob)
          setObjectUrl(url)
          return
        } catch {
          if (!cancelled) setFailed(true)
          return
        }
      }
      // 其它外部 URL：直接作为 img src（跨域引用，不转发凭据）
      if (!cancelled) setObjectUrl(src)
    }
    void load()

    return () => {
      cancelled = true
      if (url) URL.revokeObjectURL(url)
    }
  }, [src])

  if (failed) return <>{fallback ?? null}</>
  if (!objectUrl) return <>{placeholder ?? null}</>
  return <img src={objectUrl} alt={alt} className={className} />
}
