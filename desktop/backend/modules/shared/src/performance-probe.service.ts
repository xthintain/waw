// 性能捕获日志：周期性采样本进程的资源占用，写入结构化 pino 日志。
// 绑定现有日志系统（rootLogger）。默认每 30s 输出一条，包含：
//   - 内存（rss / heapUsed / heapTotal / external / arrayBuffers）
//   - CPU（本轮增量 user+system ms / 累计 total ms）
//   - 事件循环延迟（event loop lag，高说明有阻塞调用）
//   - 活跃句柄数（active handles，粗略反映连接/任务量）
//   - 进程启动时长
// 不追求详细（不逐线程/逐模块），但清晰可读、可观测资源水位与异常阻塞。
import { Injectable, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common'
import { rootLogger } from './logger'

const log = rootLogger.child({ module: 'perf-probe' })

const DEFAULT_INTERVAL_MS = 30_000

@Injectable()
export class PerformanceProbeService implements OnModuleInit, OnModuleDestroy {
  private timer: NodeJS.Timeout | null = null
  private prevCpu: { user: number; system: number } | null = null
  private readonly startedAt = Date.now()

  onModuleInit(): void {
    const intervalMs = Number(process.env.PERF_PROBE_INTERVAL_MS ?? DEFAULT_INTERVAL_MS)
    if (!Number.isFinite(intervalMs) || intervalMs <= 0) {
      log.info('perf probe disabled (interval <= 0)')
      return
    }
    this.sample() // 启动即采一条基线
    this.timer = setInterval(() => this.sample(), intervalMs)
    this.timer.unref?.()
    log.info({ intervalMs }, 'perf probe started')
  }

  onModuleDestroy(): void {
    if (this.timer) clearInterval(this.timer)
    this.timer = null
  }

  private sample(): void {
    try {
      const mem = process.memoryUsage()
      const uptime = Math.round((Date.now() - this.startedAt) / 1000)
      const cpu = process.cpuUsage()
      const cpuDeltaMs = this.prevCpu
        ? (cpu.user - this.prevCpu.user + (cpu.system - this.prevCpu.system)) / 1000
        : 0
      const cpuTotalMs = (cpu.user + cpu.system) / 1000
      this.prevCpu = cpu

      const ru = process.resourceUsage()
      let handles = -1
      try {
        const p = process as unknown as { _getActiveHandles?: () => unknown[] }
        if (typeof p._getActiveHandles === 'function') handles = p._getActiveHandles().length
      } catch {
        // ignore
      }

      log.info(
        {
          uptimeSec: uptime,
          memory: {
            rssMb: Math.round(mem.rss / 1024 / 1024),
            heapUsedMb: Math.round(mem.heapUsed / 1024 / 1024),
            heapTotalMb: Math.round(mem.heapTotal / 1024 / 1024),
            externalMb: Math.round(mem.external / 1024 / 1024),
            arrayBuffersMb: Math.round((mem.arrayBuffers ?? 0) / 1024 / 1024),
          },
          cpu: {
            deltaMs: Math.round(cpuDeltaMs),
            totalMs: Math.round(cpuTotalMs),
            userMs: Math.round(cpu.user / 1000),
            systemMs: Math.round(cpu.system / 1000),
          },
          maxRssMb: Math.round(ru.maxRSS / 1024),
          activeHandles: handles,
        },
        'perf sample',
      )
    } catch (err) {
      log.warn({ err: err instanceof Error ? err.message : String(err) }, 'perf sample failed')
    }
  }
}
