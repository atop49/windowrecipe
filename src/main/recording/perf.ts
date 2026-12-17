import { writeFileSync } from 'node:fs';

/**
 * 可选的性能采样器（默认关闭，仅在设置 WR_PERF_LOG 环境变量时启用）。
 *
 * 设计约束：
 * - 采样只在钩子回调里做 O(1) 的数组 push，绝不在回调里触碰文件系统；
 * - 独立定时器每 400ms 把采样快照写到 WR_PERF_LOG 指向的文件，供基准脚本对齐时间线；
 * - 关闭时所有方法立即返回，对正常录制路径没有可感知影响；
 * - 卸载/退出前调用 stop() 做最后一次落盘。
 */
export interface HookPerfSample {
  kind: 'mousedown' | 'keydown';
  /** 进入钩子回调时的本机 epoch 毫秒（Date.now） */
  at: number;
  /** 我们的钩子回调执行耗时（performance.now 差值，毫秒） */
  handlerMs: number;
  button?: number;
  keycode?: number;
}

class PerfRecorder {
  private readonly file = process.env.WR_PERF_LOG ?? '';
  private samples: HookPerfSample[] = [];
  private timer: NodeJS.Timeout | null = null;

  get enabled(): boolean {
    return this.file.length > 0;
  }

  start(): void {
    if (!this.enabled || this.timer) return;
    this.flush();
    this.timer = setInterval(() => this.flush(), 400);
    this.timer.unref?.();
  }

  stop(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
    this.flush();
  }

  record(sample: HookPerfSample): void {
    if (!this.enabled) return;
    this.samples.push(sample);
  }

  get count(): number {
    return this.samples.length;
  }

  private flush(): void {
    if (!this.enabled) return;
    try {
      writeFileSync(this.file, JSON.stringify({ generatedAt: Date.now(), samples: this.samples }));
    } catch {
      // 性能采样只是诊断辅助，写盘失败不得影响录制主流程。
    }
  }
}

export const perfRecorder = new PerfRecorder();
