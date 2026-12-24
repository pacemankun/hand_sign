/** 内存滑动窗口失败限流器（用于口令接口防暴力破解） */
export class SlidingWindowRateLimiter {
  private readonly buckets = new Map<string, number[]>();

  constructor(
    private readonly maxAttempts: number,
    private readonly windowMs: number,
  ) {}

  private prune(key: string, now: number): number[] {
    const timestamps = this.buckets.get(key);
    if (!timestamps || timestamps.length === 0) return [];
    const cutoff = now - this.windowMs;
    const active = timestamps.filter((t) => t > cutoff);
    if (active.length === 0) {
      this.buckets.delete(key);
    } else if (active.length !== timestamps.length) {
      this.buckets.set(key, active);
    }
    return active;
  }

  /** 判断某 key 当前是否已被限流 */
  isBlocked(key: string, now: number = Date.now()): boolean {
    return this.prune(key, now).length >= this.maxAttempts;
  }

  /** 记录一次失败尝试 */
  recordFailure(key: string, now: number = Date.now()): void {
    const active = this.prune(key, now);
    active.push(now);
    this.buckets.set(key, active);

    // 定期清理避免长期运行内存增长
    if (this.buckets.size > 5000) {
      for (const bucketKey of this.buckets.keys()) {
        this.prune(bucketKey, now);
      }
    }
  }

  /** 校验成功后清除失败计数 */
  reset(key: string): void {
    this.buckets.delete(key);
  }
}
