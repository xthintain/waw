// @Public() 装饰器：标记无需 JWT 守卫的路由（登录/注册/刷新/OAuth 入口）。
import { SetMetadata } from '@nestjs/common'

export const IS_PUBLIC_KEY = 'isPublic'
export const Public = (): MethodDecorator & ClassDecorator => SetMetadata(IS_PUBLIC_KEY, true)
