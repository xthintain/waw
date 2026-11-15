// 认证契约：登录/注册/刷新返回的会话凭据。
//
// 唯一来源。auth-service 负责签发，web 只消费；两端都从这里 re-export，
// 不要再各自声明一份（字段不一致时先改这里，再动两端）。
export interface AuthResult {
  userId: string
  email: string
  accessToken: string
  refreshToken: string
}
