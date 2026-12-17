import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { existsSync } from 'node:fs';
import { UIA_QUERY_TIMEOUT_MS, UIA_STARTUP_TIMEOUT_MS } from '../../shared/constants';

interface PendingRequest {
  resolve: (value: unknown) => void;
  timer: NodeJS.Timeout;
}

interface HelperResponse {
  id?: number;
  ok?: boolean;
  data?: unknown;
  error?: string;
}

/**
 * UiaHelper.exe 的 JSON-lines 客户端（方案 §3.4、§5.1）：
 * - 每次查询最多等待 150 ms（冷启动 2.5 s），超时立刻杀掉助手进程并返回 null；
 * - 任何失败都不能阻塞录制主流程，调用方回退到窗口级信息或 null。
 */
export class UiaClient {
  private child: ChildProcessWithoutNullStreams | null = null;
  private buffer = '';
  private nextId = 1;
  private everReady = false;
  private readonly pending = new Map<number, PendingRequest>();

  constructor(private readonly exePath: string) {}

  private ensureChild(): ChildProcessWithoutNullStreams | null {
    if (this.child && !this.child.killed) return this.child;
    if (!existsSync(this.exePath)) return null;
    try {
      const child = spawn(this.exePath, [], { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
      child.stdout.setEncoding('utf8');
      child.stderr.on('data', () => undefined);
      child.stdout.on('data', (chunk: string) => this.onData(chunk));
      child.on('error', () => this.handleExit(child));
      child.on('exit', () => this.handleExit(child));
      this.child = child;
      return child;
    } catch {
      return null;
    }
  }

  private handleExit(child: ChildProcessWithoutNullStreams): void {
    if (this.child !== child) return;
    this.child = null;
    this.buffer = '';
    this.everReady = false;
    for (const [, pending] of this.pending) {
      clearTimeout(pending.timer);
      pending.resolve(null);
    }
    this.pending.clear();
    try {
      if (!child.killed) child.kill();
    } catch {
      /* 忽略 */
    }
  }

  private onData(chunk: string): void {
    this.buffer += chunk;
    let index = this.buffer.indexOf('\n');
    while (index >= 0) {
      const line = this.buffer.slice(0, index).trim();
      this.buffer = this.buffer.slice(index + 1);
      index = this.buffer.indexOf('\n');
      if (!line) continue;
      this.everReady = true;
      let message: HelperResponse;
      try {
        message = JSON.parse(line) as HelperResponse;
      } catch {
        continue;
      }
      if (typeof message.id !== 'number') continue;
      const pending = this.pending.get(message.id);
      if (!pending) continue;
      this.pending.delete(message.id);
      clearTimeout(pending.timer);
      pending.resolve(message.ok ? (message.data ?? null) : null);
    }
  }

  /**
   * 发送一条 JSON-lines 请求。capture 由原生 GDI 直接写 PNG，耗时远大于 UIA 查询，
   * 调用方可传入独立的 timeoutMs（仍须小于录制层的 SCREENSHOT_TIMEOUT_MS）。
   */
  request(
    cmd: 'focus' | 'elementAt' | 'capture',
    args: Record<string, number | string> = {},
    timeoutMs?: number,
  ): Promise<unknown> {
    const child = this.ensureChild();
    if (!child) return Promise.resolve(null);
    return new Promise((resolve) => {
      const id = this.nextId++;
      const waitMs = timeoutMs ?? (this.everReady ? UIA_QUERY_TIMEOUT_MS : UIA_STARTUP_TIMEOUT_MS);
      const timer = setTimeout(() => {
        this.pending.delete(id);
        // 助手挂死：杀掉进程，下一次查询重新拉起（期间调用方得到 null 并走回退）。
        this.restart();
        resolve(null);
      }, waitMs);
      this.pending.set(id, { resolve, timer });
      try {
        child.stdin.write(`${JSON.stringify({ id, cmd, ...args })}\n`);
      } catch {
        clearTimeout(timer);
        this.pending.delete(id);
        this.restart();
        resolve(null);
      }
    });
  }

  private restart(): void {
    const child = this.child;
    if (child) {
      try {
        child.kill();
      } catch {
        /* 忽略 */
      }
    }
    this.child = null;
    this.everReady = false;
    this.buffer = '';
    for (const [, pending] of this.pending) {
      clearTimeout(pending.timer);
      pending.resolve(null);
    }
    this.pending.clear();
  }

  dispose(): void {
    this.restart();
  }
}
