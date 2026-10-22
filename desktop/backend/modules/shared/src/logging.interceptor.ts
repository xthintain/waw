// HTTP 入口日志拦截器：复用 @waw/logger 统一实现（优先读入站 x-request-id 保持全链路同一 id）。
export { LoggingInterceptor } from '@desktop/logger'
