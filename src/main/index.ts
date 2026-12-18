import {
  app,
  BrowserWindow,
  Menu,
  Tray,
  nativeImage,
  dialog,
  protocol,
  session,
  screen,
  shell,
} from 'electron';
import { existsSync, mkdirSync, readFileSync, statSync } from 'node:fs';
import { join, resolve, sep } from 'node:path';
import { buildDataPaths, resolveAssetPath, type DataPaths } from './paths';
import { openDatabase, type Db } from './db/connection';
import { SessionRepository } from './db/sessionRepository';
import { StepRepository } from './db/stepRepository';
import { TutorialRepository } from './db/tutorialRepository';
import { AiRunRepository } from './db/aiRunRepository';
import { ExportJobRepository } from './db/exportJobRepository';
import { RecordingController } from './recording/controller';
import { perfRecorder } from './recording/perf';
import { WindowsAdapter } from './recording/windowsAdapter';
import { SampleService } from './services/sampleService';
import { TutorialService } from './services/tutorialService';
import { HotkeyService } from './services/hotkeyService';
import { StepService } from './services/stepService';
import { AiClient } from './services/ai/aiClient';
import { AiSettingsService } from './services/ai/aiSettingsService';
import { AiDraftService } from './services/ai/aiDraftService';
import { AiReviewService } from './services/ai/aiReview';
import { AiDeepDraftService } from './services/ai/aiDeepDraft';
import { AiOrganizeService } from './services/ai/aiOrganize';
import { OverviewService } from './services/overviewService';
import { PrecheckService } from './services/export/precheckService';
import { ExportService } from './services/export/exportService';
import { ElectronBaker, ElectronPdfRenderer } from './services/export/electronExportRuntime';
import { SettingsStore } from './settings';
import { registerIpc } from './ipc';
import { APP_ID, APP_NAME, DEFAULT_HOTKEYS, type HotkeyAction } from '../shared/constants';
import {
  defaultRecordingPreferences,
  IPC,
  type AppInfo,
  type HotkeysView,
  type RecordingPreferences,
  type RecordingState,
} from '../shared/types';
import { comboFromAccelerator } from './recording/keys';
import { AppError, toAppError } from '../shared/errors';

const ASSET_SCHEME = 'wr-asset';
const HUD_COLLAPSED_WIDTH = 176;
const HUD_COLLAPSED_HEIGHT = 40;
const HUD_EXPANDED_WIDTH = 560;
const HUD_EXPANDED_HEIGHT = 92;
const HUD_MARGIN = 16;

interface StoredHudPosition {
  x: number;
  y: number;
}

protocol.registerSchemesAsPrivileged([
  {
    scheme: ASSET_SCHEME,
    privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true },
  },
]);

// 自动化测试可用独立数据目录，避免碰触用户真实数据；必须在单实例锁之前设置。
if (process.env.WR_USER_DATA_DIR) {
  app.setPath('userData', process.env.WR_USER_DATA_DIR);
}

const gotSingleInstanceLock = app.requestSingleInstanceLock();
if (!gotSingleInstanceLock) {
  app.quit();
}

let mainWindow: BrowserWindow | null = null;
let hudWindow: BrowserWindow | null = null;
let tray: Tray | null = null;
let db: Db | null = null;
let controller: RecordingController | null = null;
let adapter: WindowsAdapter | null = null;
let hotkeyService: HotkeyService | null = null;
let aiDraftService: AiDraftService | null = null;
let exportService: ExportService | null = null;
let lastAutoAiTutorialId: string | null = null;
let recordingUiActive = false;
let isQuitting = false;
let settingsStore: SettingsStore | null = null;
let recordingPreferences: RecordingPreferences = defaultRecordingPreferences();
let hudPosition: StoredHudPosition | null = null;
let hudAdjusting = false;
let hudSaveTimer: NodeJS.Timeout | null = null;

function resourcesRoot(): string {
  // 打包后 extraResources 把 resources/ 平铺到 process.resourcesPath；开发时位于项目根目录。
  return app.isPackaged ? process.resourcesPath : join(app.getAppPath(), 'resources');
}

function preloadPath(): string {
  return join(__dirname, '../preload/index.js');
}

async function loadRenderer(win: BrowserWindow, hash = ''): Promise<void> {
  const devUrl = process.env['ELECTRON_RENDERER_URL'];
  if (devUrl) {
    await win.loadURL(`${devUrl}${hash ? `#${hash}` : ''}`);
  } else {
    await win.loadFile(join(__dirname, '../renderer/index.html'), hash ? { hash: hash.slice(1) } : undefined);
  }
}

function hardenContents(win: BrowserWindow): void {
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', (event, url) => {
    const current = win.webContents.getURL();
    const devUrl = process.env['ELECTRON_RENDERER_URL'];
    const allowedPrefix = devUrl ?? 'file://';
    // 仅允许本应用渲染页自身的同源导航（含刷新）；任何外链一律阻止。
    if (!current || !url.startsWith(allowedPrefix)) event.preventDefault();
  });
  win.webContents.on('will-attach-webview', (event) => event.preventDefault());
}

function applyContentSecurityPolicy(): void {
  const dev = !app.isPackaged;
  const csp = [
    "default-src 'self'",
    dev ? "script-src 'self' 'unsafe-inline' 'unsafe-eval'" : "script-src 'self'",
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob: wr-asset:",
    "font-src 'self' data:",
    dev ? "connect-src 'self' ws: http://localhost:* http://127.0.0.1:*" : "connect-src 'self'",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'none'",
    "frame-src 'none'",
  ].join('; ');
  session.defaultSession.webRequest.onHeadersReceived((details, callback) => {
    callback({
      responseHeaders: {
        ...(details.responseHeaders ?? {}),
        'Content-Security-Policy': [csp],
      },
    });
  });
}

function registerAssetProtocol(paths: DataPaths): void {
  protocol.handle(ASSET_SCHEME, (request) => {
    try {
      const url = new URL(request.url);
      if (url.host !== 'assets') return new Response('Not found', { status: 404 });
      const segments = url.pathname
        .split('/')
        .filter(Boolean)
        .map((part) => decodeURIComponent(part));
      const relative = segments.join('/');
      // 仅开放三类只读资源路径，拒绝任意文件读取。
      if (!/^(samples|tutorials|baked)\//.test(relative)) return new Response('Not found', { status: 404 });
      const candidate = resolveAssetPath(paths.assetsDir, relative);
      if (!candidate) return new Response('Not found', { status: 404 });
      const absolute = resolve(candidate);
      const root = resolve(paths.assetsDir);
      if (absolute !== root && !absolute.startsWith(`${root}${sep}`)) {
        return new Response('Not found', { status: 404 });
      }
      if (!existsSync(absolute)) return new Response('Not found', { status: 404 });
      const info = statSync(absolute);
      if (!info.isFile() || info.size > 64 * 1024 * 1024) return new Response('Not found', { status: 404 });
      const data = readFileSync(absolute);
      const contentType = absolute.toLowerCase().endsWith('.png')
        ? 'image/png'
        : absolute.toLowerCase().endsWith('.json')
          ? 'application/json; charset=utf-8'
          : 'application/octet-stream';
      return new Response(new Uint8Array(data), {
        status: 200,
        headers: { 'content-type': contentType, 'cache-control': 'no-store' },
      });
    } catch {
      return new Response('Not found', { status: 404 });
    }
  });
}

function createMainWindow(): BrowserWindow {
  const win = new BrowserWindow({
    width: 1360,
    height: 860,
    minWidth: 1024,
    minHeight: 680,
    show: false,
    backgroundColor: '#FFFFFF',
    title: APP_NAME,
    icon: join(resourcesRoot(), 'icon.png'),
    autoHideMenuBar: true,
    webPreferences: {
      preload: preloadPath(),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      webSecurity: true,
      spellcheck: false,
    },
  });
  hardenContents(win);
  win.once('ready-to-show', () => {
    if (!recordingUiActive) win.show();
  });
  win.on('show', () => updateOwnRects());
  win.on('hide', () => updateOwnRects());
  win.on('move', () => updateOwnRects());
  win.on('resize', () => updateOwnRects());
  win.on('close', (event) => {
    if (!isQuitting) {
      event.preventDefault();
      win.hide();
    }
  });
  win.on('closed', () => {
    mainWindow = null;
  });
  void loadRenderer(win);
  return win;
}

function createHudWindow(): BrowserWindow {
  const win = new BrowserWindow({
    width: HUD_COLLAPSED_WIDTH,
    height: HUD_COLLAPSED_HEIGHT,
    show: false,
    frame: false,
    transparent: true,
    backgroundColor: '#00000000',
    hasShadow: false,
    alwaysOnTop: true,
    skipTaskbar: true,
    focusable: false,
    resizable: false,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    acceptFirstMouse: true,
    title: `${APP_NAME} 录制控制`,
    icon: join(resourcesRoot(), 'icon.png'),
    webPreferences: {
      preload: preloadPath(),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      webSecurity: true,
      spellcheck: false,
    },
  });
  hardenContents(win);
  // 录制 HUD 不进入截图：Windows 上使用 WDA_EXCLUDEFROMCAPTURE，desktopCapturer 会跳过该窗口。
  win.setContentProtection(true);
  win.setAlwaysOnTop(true, 'floating');
  win.on('close', (event) => {
    if (!isQuitting) {
      event.preventDefault();
      win.hide();
    }
  });
  win.on('closed', () => {
    hudWindow = null;
  });
  win.on('moved', () => {
    if (hudAdjusting) return;
    const [x, y] = win.getPosition();
    scheduleHudPositionSave(x, y);
    updateOwnRects();
  });
  void loadRenderer(win, '/hud');
  return win;
}

function clampHudBounds(x: number, y: number, width: number, height: number): StoredHudPosition {
  const display = screen.getDisplayNearestPoint({ x: x + width / 2, y: y + Math.min(height, 40) / 2 });
  const area = display.workArea;
  return {
    x: Math.round(Math.min(Math.max(x, area.x), Math.max(area.x, area.x + area.width - width))),
    y: Math.round(Math.min(Math.max(y, area.y), Math.max(area.y, area.y + area.height - height))),
  };
}

function scheduleHudPositionSave(x: number, y: number): void {
  hudPosition = { x, y };
  if (hudSaveTimer) clearTimeout(hudSaveTimer);
  hudSaveTimer = setTimeout(() => {
    hudSaveTimer = null;
    if (!settingsStore || !hudPosition) return;
    try {
      const current = settingsStore.get().extra;
      settingsStore.update({ extra: { ...current, hudPosition: hudPosition } });
    } catch (error) {
      console.error('[WindowRecipe] failed to save HUD position:', error);
    }
  }, 350);
}

/** 录制开始时把 HUD 复位到收起状态并放到记忆位置（默认主屏右上角）。 */
function positionHud(): void {
  if (!hudWindow) return;
  const area = screen.getPrimaryDisplay().workArea;
  const stored = hudPosition ?? {
    x: area.x + area.width - HUD_COLLAPSED_WIDTH - HUD_MARGIN,
    y: area.y + HUD_MARGIN,
  };
  const safe = clampHudBounds(stored.x, stored.y, HUD_COLLAPSED_WIDTH, HUD_COLLAPSED_HEIGHT);
  hudAdjusting = true;
  try {
    hudWindow.setBounds({
      x: safe.x,
      y: safe.y,
      width: HUD_COLLAPSED_WIDTH,
      height: HUD_COLLAPSED_HEIGHT,
    });
  } finally {
    hudAdjusting = false;
  }
  updateOwnRects();
}

/** HUD 展开/收起：保持右边缘与顶部不动，并夹在所在显示器工作区内。 */
function setHudExpanded(expanded: boolean): { expanded: boolean } {
  if (!hudWindow || hudWindow.isDestroyed()) return { expanded: false };
  const [oldX, oldY] = hudWindow.getPosition();
  const [oldWidth] = hudWindow.getSize();
  const width = expanded ? HUD_EXPANDED_WIDTH : HUD_COLLAPSED_WIDTH;
  const height = expanded ? HUD_EXPANDED_HEIGHT : HUD_COLLAPSED_HEIGHT;
  const anchored = clampHudBounds(oldX + oldWidth - width, oldY, width, height);
  hudAdjusting = true;
  try {
    hudWindow.setBounds({ x: anchored.x, y: anchored.y, width, height });
  } finally {
    hudAdjusting = false;
  }
  if (!expanded) scheduleHudPositionSave(anchored.x, anchored.y);
  updateOwnRects();
  return { expanded };
}

/** 渲染层通过指针事件驱动悬浮窗移动（不依赖可聚焦窗口的拖拽热区）。 */
function moveHudBy(dx: number, dy: number): { x: number; y: number } {
  if (!hudWindow || hudWindow.isDestroyed()) return hudPosition ?? { x: 0, y: 0 };
  const bounds = hudWindow.getBounds();
  const next = clampHudBounds(
    bounds.x + Math.round(dx),
    bounds.y + Math.round(dy),
    bounds.width,
    bounds.height,
  );
  if (next.x !== bounds.x || next.y !== bounds.y) {
    hudAdjusting = true;
    try {
      hudWindow.setBounds({ x: next.x, y: next.y, width: bounds.width, height: bounds.height });
    } finally {
      hudAdjusting = false;
    }
  }
  scheduleHudPositionSave(next.x, next.y);
  updateOwnRects();
  return next;
}

/** 把主窗与 HUD 的可见窗口矩形（物理像素）上报给控制器，从源头过滤对自有界面的点击。 */
function updateOwnRects(): void {
  if (!controller) return;
  const rects: Array<{ x: number; y: number; width: number; height: number }> = [];
  for (const win of [mainWindow, hudWindow]) {
    if (!win || win.isDestroyed() || !win.isVisible()) continue;
    const bounds = win.getBounds();
    const scale = screen.getDisplayMatching(bounds).scaleFactor || 1;
    rects.push({
      x: Math.floor(bounds.x * scale),
      y: Math.floor(bounds.y * scale),
      width: Math.ceil(bounds.width * scale),
      height: Math.ceil(bounds.height * scale),
    });
  }
  controller.setOwnWindowRects(rects);
}

function showMainWindow(): void {
  if (!mainWindow || mainWindow.isDestroyed()) {
    mainWindow = createMainWindow();
    return;
  }
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.show();
  mainWindow.focus();
}

function broadcast(channel: string, payload: unknown): void {
  for (const win of [mainWindow, hudWindow]) {
    if (win && !win.isDestroyed() && !win.webContents.isDestroyed()) {
      win.webContents.send(channel, payload);
    }
  }
}

function currentState(): RecordingState | null {
  return controller?.getState() ?? null;
}

function handleStateChange(state: RecordingState): void {
  broadcast(IPC.recordingStateEvent, state);
  refreshTrayMenu();
  // 录制结束：模板初稿已经同步建好，随后在后台按配置启动 AI 补齐，不阻塞编辑器打开。
  if (
    (state.status === 'idle' || state.status === 'error') &&
    state.lastFinishedTutorialId &&
    state.lastFinishedTutorialId !== lastAutoAiTutorialId
  ) {
    lastAutoAiTutorialId = state.lastFinishedTutorialId;
    try {
      aiDraftService?.startAutoDraft(state.lastFinishedTutorialId);
    } catch (error) {
      console.error('[WindowRecipe] failed to start auto AI draft:', error);
    }
  }
  const active = state.status === 'recording' || state.status === 'paused';
  if (active) {
    if (mainWindow && mainWindow.isVisible()) mainWindow.hide();
    if (!recordingUiActive) {
      recordingUiActive = true;
      positionHud();
      if (hudWindow) {
        hudWindow.showInactive();
        hudWindow.setAlwaysOnTop(true, 'floating');
      }
      updateOwnRects();
    }
  } else if (recordingUiActive) {
    recordingUiActive = false;
    hudWindow?.hide();
    showMainWindow();
    updateOwnRects();
  }
}

function handleHotkeysChange(view: HotkeysView): void {
  broadcast(IPC.hotkeysStateEvent, view);
  controller?.setIgnoredShortcuts(view.items.map((item) => comboFromAccelerator(item.accelerator)));
}

function refreshTrayMenu(): void {
  if (!tray) return;
  const state = currentState();
  const status = state?.status ?? 'idle';
  const active = status === 'recording' || status === 'paused';
  tray.setToolTip(
    status === 'recording'
      ? `${APP_NAME} — 录制中${state ? ` · ${state.stepCount} 步` : ''}`
      : status === 'paused'
        ? `${APP_NAME} — 已暂停`
        : `${APP_NAME} — 待机`,
  );
  tray.setContextMenu(
    Menu.buildFromTemplate([
      { label: '显示主窗口', click: () => showMainWindow() },
      { type: 'separator' },
      { label: '开始录制', enabled: status === 'idle', click: () => void runHotkeyAction('start') },
      { label: '暂停录制', enabled: status === 'recording', click: () => void runHotkeyAction('pause') },
      {
        label: '继续录制',
        enabled: status === 'paused',
        click: () => void runHotkeyAction('resume' as HotkeyAction),
      },
      { label: '停止录制', enabled: active, click: () => void runHotkeyAction('stop') },
      { type: 'separator' },
      { label: '退出 WindowRecipe', click: () => void quitApplication() },
    ]),
  );
}

function createTray(): void {
  const iconPath = join(resourcesRoot(), 'tray.png');
  const image = existsSync(iconPath) ? nativeImage.createFromPath(iconPath) : nativeImage.createEmpty();
  tray = new Tray(image);
  tray.on('click', () => showMainWindow());
  tray.on('double-click', () => showMainWindow());
  refreshTrayMenu();
}

function reportActionError(error: unknown): void {
  const appError = toAppError(error);
  console.error('[WindowRecipe] hotkey/tray action failed:', appError.code, appError.message);
  broadcast(IPC.appActionError, { code: appError.code, message: appError.message });
  if (!appError.recoverable) {
    dialog
      .showMessageBox({ type: 'error', title: APP_NAME, message: appError.message })
      .catch(() => undefined);
  }
}

async function runHotkeyAction(action: HotkeyAction | 'resume'): Promise<void> {
  if (!controller) return;
  try {
    const status = controller.getState().status;
    if (action === 'start') {
      if (status === 'idle') await controller.start();
      return;
    }
    if (action === 'stop') {
      if (status === 'recording' || status === 'paused') await controller.stop();
      return;
    }
    if (action === 'pause') {
      if (status === 'recording') await controller.pause();
      else if (status === 'paused') await controller.resume();
      return;
    }
    if (action === 'resume' && status === 'paused') await controller.resume();
  } catch (error) {
    reportActionError(error);
  }
}

async function quitApplication(): Promise<void> {
  if (isQuitting) return;
  try {
    const status = controller?.getState().status;
    if (status === 'recording' || status === 'paused') await controller?.stop();
  } catch (error) {
    console.error('[WindowRecipe] failed to stop recording during quit:', error);
  }
  perfRecorder.stop();
  aiDraftService?.cancelAll();
  try {
    await exportService?.dispose();
  } catch (error) {
    console.error('[WindowRecipe] failed to dispose export service during quit:', error);
  }
  isQuitting = true;
  try {
    hotkeyService?.dispose();
  } catch {
    /* 忽略 */
  }
  adapter?.dispose();
  try {
    if (db?.open) db.close();
  } catch {
    /* 忽略 */
  }
  if (tray) {
    tray.destroy();
    tray = null;
  }
  app.quit();
}

function buildAppInfo(paths: DataPaths): AppInfo {
  return {
    name: APP_NAME,
    version: app.getVersion(),
    platform: process.platform,
    isPackaged: app.isPackaged,
    dataDir: paths.userDataDir,
  };
}

async function bootstrap(): Promise<void> {
  app.setAppUserModelId(APP_ID);
  Menu.setApplicationMenu(null);
  perfRecorder.start();

  const userDataDir = app.getPath('userData');
  const paths = buildDataPaths(userDataDir);
  for (const dir of [
    paths.userDataDir,
    paths.assetsDir,
    paths.tutorialsAssetsDir,
    paths.samplesAssetsDir,
    paths.bakedAssetsDir,
    paths.exportsDir,
    paths.backupsDir,
    paths.logsDir,
  ]) {
    mkdirSync(dir, { recursive: true });
  }

  try {
    db = openDatabase(paths.databaseFile, { backupDirectory: paths.backupsDir }).db;
  } catch (error) {
    const message = error instanceof Error ? error.message : '未知错误';
    dialog.showErrorBox('无法打开教程数据库', `${message}\n\n数据目录：${paths.userDataDir}`);
    app.quit();
    return;
  }

  applyContentSecurityPolicy();
  registerAssetProtocol(paths);

  const tutorialRepo = new TutorialRepository(db);
  const stepRepo = new StepRepository(db);
  const sessionRepo = new SessionRepository(db);
  const samples = new SampleService(
    db,
    paths,
    join(resourcesRoot(), 'samples'),
    tutorialRepo,
    stepRepo,
    sessionRepo,
  );
  const tutorials = new TutorialService(tutorialRepo, stepRepo, paths);

  const settings = new SettingsStore(join(paths.userDataDir, 'settings.json'));
  settingsStore = settings;
  const savedExtra = settings.get().extra;
  const savedPrefs = savedExtra.recording as Partial<RecordingPreferences> | undefined;
  recordingPreferences = {
    captureMode: savedPrefs?.captureMode === 'brief' ? 'brief' : 'detailed',
    captureBeforeFrame: savedPrefs?.captureBeforeFrame !== false,
  };
  const savedHudPos = savedExtra.hudPosition as Partial<StoredHudPosition> | undefined;
  if (
    savedHudPos &&
    typeof savedHudPos.x === 'number' &&
    typeof savedHudPos.y === 'number' &&
    Number.isFinite(savedHudPos.x) &&
    Number.isFinite(savedHudPos.y)
  ) {
    hudPosition = { x: Math.round(savedHudPos.x), y: Math.round(savedHudPos.y) };
  }
  const aiRuns = new AiRunRepository(db);
  const aiClient = new AiClient();
  const aiSettings = new AiSettingsService(settings, aiClient);
  const stepService = new StepService(stepRepo, tutorialRepo, paths);
  const aiDraft = new AiDraftService({
    steps: stepService,
    stepRepo,
    tutorials: tutorialRepo,
    runs: aiRuns,
    settings: aiSettings,
    client: aiClient,
  });
  aiDraft.setEmitter((progress) => broadcast(IPC.aiProgressEvent, progress));
  aiDraftService = aiDraft;
  const precheckService = new PrecheckService({
    tutorials: tutorialRepo,
    steps: stepRepo,
    paths,
    isAiRunning: (tutorialId) => aiDraft.getProgress(tutorialId)?.status === 'running',
  });
  const exportBaker = new ElectronBaker({
    preloadPath: preloadPath(),
    loadBakePage: (win) => loadRenderer(win, '/bake'),
  });
  const aiReview = new AiReviewService({
    tutorials: tutorialRepo,
    steps: stepRepo,
    settings: aiSettings,
    client: aiClient,
    baker: exportBaker,
    assetsDir: paths.assetsDir,
    runs: aiRuns,
  });
  const aiOrganize = new AiOrganizeService({
    tutorials: tutorialRepo,
    steps: stepRepo,
    settings: aiSettings,
    client: aiClient,
    runs: aiRuns,
  });
  const aiDeepDraft = new AiDeepDraftService({
    tutorials: tutorialRepo,
    steps: stepRepo,
    settings: aiSettings,
    client: aiClient,
    baker: exportBaker,
    assetsDir: paths.assetsDir,
    runs: aiRuns,
  });
  const overview = new OverviewService({ db, paths, aiRuns });
  exportService = new ExportService({
    precheck: precheckService,
    jobs: new ExportJobRepository(db),
    tutorials: tutorialRepo,
    paths,
    baker: exportBaker,
    pdf: new ElectronPdfRenderer({
      loadHtmlFile: (win, filePath) => win.loadFile(filePath),
    }),
    locate: (filePath) => shell.showItemInFolder(filePath),
    emit: (progress) => broadcast(IPC.exportProgressEvent, progress),
  });
  exportService.prepare();
  const initialAccelerators = {
    start: settings.get().hotkeys.start || DEFAULT_HOTKEYS.start,
    stop: settings.get().hotkeys.stop || DEFAULT_HOTKEYS.stop,
    pause: settings.get().hotkeys.pause || DEFAULT_HOTKEYS.pause,
  };

  adapter = new WindowsAdapter(join(resourcesRoot(), 'UiaHelper.exe'));
  const recordingController = new RecordingController({
    adapter,
    paths,
    tutorials: tutorialRepo,
    steps: stepRepo,
    sessions: sessionRepo,
    onStateChange: handleStateChange,
    ownProcessId: process.pid,
    captureMode: recordingPreferences.captureMode,
    ignoredShortcuts: Object.values(initialAccelerators).map((accelerator) =>
      comboFromAccelerator(accelerator),
    ),
  });
  recordingController.setCaptureBeforeFrame(recordingPreferences.captureBeforeFrame);
  controller = recordingController;
  adapter.setInputSink({
    onMouseDown: (event) => recordingController.handleMouseDown(event),
    onMouseUp: (event) => recordingController.handleMouseUp(event),
    onWheel: (event) => recordingController.handleWheel(event),
    onKeyDown: (event) => recordingController.handleKeyDown(event),
  });

  hotkeyService = new HotkeyService(
    settings,
    (action) => {
      void runHotkeyAction(action);
    },
    handleHotkeysChange,
  );

  registerIpc({
    appInfo: () => buildAppInfo(paths),
    tutorials,
    samples,
    recording: recordingController,
    hotkeys: hotkeyService,
    steps: stepService,
    ai: aiDraft,
    aiSettings,
    aiReview,
    aiDeepDraft,
    aiOrganize,
    overview,
    aiRuns,
    export: exportService,
    assetsDir: paths.assetsDir,
    recordingPrefs: {
      get: () => recordingPreferences,
      update: (patch) => {
        recordingPreferences = { ...recordingPreferences, ...patch };
        controller?.setCaptureMode(recordingPreferences.captureMode);
        controller?.setCaptureBeforeFrame(recordingPreferences.captureBeforeFrame);
        if (settingsStore) {
          const extra = settingsStore.get().extra;
          settingsStore.update({ extra: { ...extra, recording: recordingPreferences } });
        }
        return recordingPreferences;
      },
    },
    hud: { setExpanded: setHudExpanded, moveBy: moveHudBy },
  });

  mainWindow = createMainWindow();
  hudWindow = createHudWindow();
  hudWindow.on('show', () => updateOwnRects());
  hudWindow.on('hide', () => updateOwnRects());
  hudWindow.on('resize', () => updateOwnRects());
  createTray();
  hotkeyService.registerAll();
  controller.setIgnoredShortcuts(
    hotkeyService.getView().items.map((item) => comboFromAccelerator(item.accelerator)),
  );
}

if (gotSingleInstanceLock) {
  app.on('second-instance', () => {
    showMainWindow();
  });

  app.on('before-quit', (event) => {
    if (!isQuitting) {
      event.preventDefault();
      void quitApplication();
    }
  });

  // 托盘常驻应用：关闭所有窗口不退出，由托盘菜单“退出”结束进程。
  app.on('window-all-closed', () => undefined);

  app
    .whenReady()
    .then(bootstrap)
    .catch((error: unknown) => {
      const appError = error instanceof AppError ? error : toAppError(error);
      dialog.showErrorBox('WindowRecipe 启动失败', appError.message);
      app.quit();
    });
}
