/** 开发用：跳过登录页，启动时自动调用 /auth/local/login。生产环境勿开启。 */
import { authApi, type AuthResult } from '../services/api'

export function isSkipLoginEnabled(): boolean {
  const v = import.meta.env.VITE_SKIP_LOGIN
  return v === '1' || v === 'true'
}

export function autoLoginCredentials(): { email: string; password: string } {
  return {
    email:
      (import.meta.env.VITE_AUTO_LOGIN_EMAIL as string | undefined)?.trim() || 'demo@example.com',
    password: (import.meta.env.VITE_AUTO_LOGIN_PASSWORD as string | undefined) || 'Demo1234',
  }
}

/** VITE_SKIP_LOGIN 模式下重新登录（refresh 失效时兜底）。 */
export async function performAutoLogin(): Promise<AuthResult> {
  const { email, password } = autoLoginCredentials()
  return authApi.login(email, password)
}
