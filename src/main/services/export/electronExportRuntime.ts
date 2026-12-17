import { randomUUID } from 'node:crypto';
import { rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { BrowserWindow, ipcMain, type IpcMainEvent } from 'electron';
import { AppError, toAppError } from '../../../shared/errors';
import { escapeHtml } from '../../../shared/rules/exportRender';
import { IPC, type BakeRequest, type BakeResponse } from '../../../shared/types';
import { pngDataUrl, pngFromDataUrl } from './png';
import type { BakeInput, ExportBaker, ExportPdfRenderer } from './exportService';

interface Deferred {
  promise: Promise<void>;
  resolve: () => void;
  reject: (error: Error) => void;
}

function deferred(): Deferred {
  let resolve!: () => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<void>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  // 防止未被等待的拒绝变成进程级 unhandledRejection；真正的错误由调用方 await 捕获。
  promise.catch(() => undefined);
  return { promise, resolve, reject };
}

function hardenHidden(win: BrowserWindow): void {
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', (event) => event.preventDefault());
  win.webContents.on('will-attach-webview', (event) => event.preventDefault());
}

interface PendingBake {
  resolve: (buffer: Buffer) => void;
  reject: (error: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

export interface ElectronBakerOptions {
  preloadPath: string;
  loadBakePage: (win: BrowserWindow) => Promise<void>;
  timeoutMs?: number;
}

/**
 * 隐藏窗口标注烘焙器：只把单张原图的 data URL 与标注 JSON 交给渲染层 #/bake，
 * 由共享 drawAnnotation 绘制后返回 PNG。不暴露数据库、文件系统或教程元数据。
 */
export class ElectronBaker implements ExportBaker {
  private win: BrowserWindow | null = null;
  private ready: Deferred | null = null;
  private readonly pending = new Map<string, PendingBake>();
  private disposed = false;

  private readonly onReady = (event: IpcMainEvent): void => {
    if (this.win && !this.win.isDestroyed() && event.sender.id === this.win.webContents.id) {
      this.ready?.resolve();
    }
  };

  private readonly onResponse = (event: IpcMainEvent, response: unknown): void => {
    if (!this.win || this.win.isDestroyed() || event.sender.id !== this.win.webContents.id) return;
    if (!response || typeof response !== 'object') return;
    const data = response as BakeResponse;
    if (typeof data.id !== 'string') return;
    const pending = this.pending.get(data.id);
    if (!pending) return;
    this.pending.delete(data.id);
    clearTimeout(pending.timer);
    if (!data.ok || typeof data.dataUrl !== 'string') {
      pending.reject(new Error(data.error || '标注烘焙页返回失败。'));
      return;
    }
    const png = pngFromDataUrl(data.dataUrl);
    if (!png) {
      pending.reject(new Error('标注烘焙页返回的图片不是有效 PNG。'));
      return;
    }
    pending.resolve(png);
  };

  constructor(private readonly options: ElectronBakerOptions) {
    ipcMain.on(IPC.bakeReady, this.onReady);
    ipcMain.on(IPC.bakeResponse, this.onResponse);
  }

  private destroyWindow(reason: Error): void {
    const win = this.win;
    const ready = this.ready;
    this.win = null;
    this.ready = null;
    ready?.reject(reason);
    for (const [id, pending] of this.pending) {
      clearTimeout(pending.timer);
      this.pending.delete(id);
      pending.reject(reason);
    }
    if (win && !win.isDestroyed()) {
      try {
        win.destroy();
      } catch {
        /* 窗口可能正在销毁 */
      }
    }
  }

  private async ensureWindow(): Promise<BrowserWindow> {
    if (this.disposed) throw new Error('标注烘焙器已释放。');
    if (this.win && !this.win.isDestroyed() && this.ready) {
      await this.ready.promise;
      if (this.win && !this.win.isDestroyed()) return this.win;
      throw new Error('标注烘焙窗口在准备期间被关闭。');
    }

    const win = new BrowserWindow({
      show: false,
      width: 1200,
      height: 900,
      backgroundColor: '#FFFFFF',
      title: 'WindowRecipe 导出烘焙',
      webPreferences: {
        preload: this.options.preloadPath,
        contextIsolation: true,
        sandbox: true,
        nodeIntegration: false,
        webSecurity: true,
        backgroundThrottling: false,
        spellcheck: false,
      },
    });
    this.win = win;
    const ready = deferred();
    this.ready = ready;
    hardenHidden(win);
    win.on('closed', () => {
      if (this.win === win) {
        this.win = null;
        this.ready = null;
        ready.reject(new Error('标注烘焙窗口被关闭。'));
        this.rejectAllPending(new Error('标注烘焙窗口被关闭。'));
      }
    });
    win.webContents.on('did-fail-load', (_event, code, description) => {
      if (this.win === win) {
        this.destroyWindow(new Error(`标注烘焙页加载失败（${code}）：${description}`));
      }
    });
    this.options.loadBakePage(win).catch((error: unknown) => {
      if (this.win === win) {
        this.destroyWindow(error instanceof Error ? error : new Error(String(error)));
      }
    });
    await ready.promise;
    if (!this.win || this.win.isDestroyed()) throw new Error('标注烘焙窗口未能就绪。');
    return win;
  }

  private rejectAllPending(error: Error): void {
    for (const [id, pending] of this.pending) {
      clearTimeout(pending.timer);
      this.pending.delete(id);
      pending.reject(error);
    }
  }

  async bake(input: BakeInput): Promise<Buffer> {
    const win = await this.ensureWindow();
    const id = `bake_${randomUUID()}`;
    const timeoutMs = this.options.timeoutMs ?? 15_000;
    const request: BakeRequest = {
      id,
      dataUrl: pngDataUrl(input.rawPng),
      annotation: input.annotation,
    };
    return await new Promise<Buffer>((resolve, reject) => {
      const timer = setTimeout(() => {
        if (this.pending.has(id)) {
          this.destroyWindow(new AppError('EXP_BAKE_TIMEOUT', '图片标注烘焙超时（15 秒）。'));
        }
      }, timeoutMs);
      if (typeof timer === 'object' && 'unref' in timer && typeof timer.unref === 'function') {
        timer.unref();
      }
      this.pending.set(id, { resolve, reject, timer });
      try {
        win.webContents.send(IPC.bakeRequest, request);
      } catch (error) {
        this.pending.delete(id);
        clearTimeout(timer);
        reject(toAppError(error));
      }
    });
  }

  cancel(): void {
    this.destroyWindow(new Error('烘焙已取消。'));
  }

  dispose(): void {
    this.disposed = true;
    ipcMain.removeListener(IPC.bakeReady, this.onReady);
    ipcMain.removeListener(IPC.bakeResponse, this.onResponse);
    this.destroyWindow(new Error('烘焙器已释放。'));
  }
}

export interface ElectronPdfRendererOptions {
  loadHtmlFile: (win: BrowserWindow, filePath: string) => Promise<void>;
  timeoutMs?: number;
  tempDir?: string;
}

/** 隐藏窗口渲染自包含 HTML 并打印为 A4 PDF；禁用 JavaScript，页眉页脚由 Chromium 模板生成。 */
export class ElectronPdfRenderer implements ExportPdfRenderer {
  private win: BrowserWindow | null = null;
  private tempFile: string | null = null;

  constructor(private readonly options: ElectronPdfRendererOptions) {}

  private footerTemplate(title: string): string {
    return (
      "<div style=\"width:100%;padding:0 12mm;font-family:'Microsoft YaHei','Segoe UI',sans-serif;" +
      'font-size:9px;color:#6F6A60;display:flex;justify-content:space-between;align-items:center;">' +
      `<span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;max-width:70%;">${escapeHtml(title)}</span>` +
      '<span>第 <span class="pageNumber"></span> / <span class="totalPages"></span> 页</span></div>'
    );
  }

  async render(html: string, title: string): Promise<Buffer> {
    this.destroy();
    const dir = this.options.tempDir ?? tmpdir();
    const file = join(dir, `windowrecipe-export-${randomUUID()}.html`);
    writeFileSync(file, html, 'utf8');
    this.tempFile = file;
    const win = new BrowserWindow({
      show: false,
      width: 900,
      height: 1200,
      backgroundColor: '#FFFFFF',
      title: 'WindowRecipe 导出渲染',
      webPreferences: {
        contextIsolation: true,
        sandbox: true,
        nodeIntegration: false,
        webSecurity: true,
        javascript: false,
        spellcheck: false,
      },
    });
    this.win = win;
    hardenHidden(win);
    try {
      await this.options.loadHtmlFile(win, file);
      const timeoutMs = this.options.timeoutMs ?? 30_000;
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        const pdf = await Promise.race([
          win.webContents.printToPDF({
            printBackground: true,
            displayHeaderFooter: true,
            headerTemplate: '<span></span>',
            footerTemplate: this.footerTemplate(title),
            pageSize: 'A4',
            preferCSSPageSize: false,
            margins: { top: 0.5, bottom: 0.6, left: 0.45, right: 0.45 },
          }),
          new Promise<never>((_, reject) => {
            timer = setTimeout(() => {
              reject(new AppError('EXP_RENDER_FAILED', 'PDF 渲染超时（30 秒）。'));
            }, timeoutMs);
            if (typeof timer === 'object' && 'unref' in timer && typeof timer.unref === 'function') {
              timer.unref();
            }
          }),
        ]);
        return pdf;
      } finally {
        if (timer !== undefined) clearTimeout(timer);
      }
    } finally {
      this.destroy();
    }
  }

  destroy(): void {
    if (this.win && !this.win.isDestroyed()) {
      try {
        this.win.destroy();
      } catch {
        /* ignore */
      }
    }
    this.win = null;
    if (this.tempFile) {
      try {
        rmSync(this.tempFile, { force: true });
      } catch {
        /* ignore */
      }
    }
    this.tempFile = null;
  }

  dispose(): void {
    this.destroy();
  }
}
