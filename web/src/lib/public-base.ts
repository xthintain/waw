/** Vite 会把空字符串 VITE_* 内联进代码；`??` 不会回退，请求会丢掉 `/api` 前缀。 */
export function resolvePublicBase(envValue: string | undefined, fallback: string): string {
  const v = envValue?.trim()
  return v || fallback
}
