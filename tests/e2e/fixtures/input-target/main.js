const { app, BrowserWindow } = require('electron');
const path = require('node:path');
// 测试靶机：让 Chromium 的无障碍树立即就绪，避免首次 UIA 查询冷启动超时导致录制回退为“未采集”。
app.commandLine.appendSwitch('force-renderer-accessibility');
app.whenReady().then(() => {
  const win = new BrowserWindow({
    width: 820,
    height: 520,
    x: 120,
    y: 140,
    title: 'WindowRecipe 输入测试目标',
    backgroundColor: '#ffffff',
    webPreferences: { contextIsolation: true, sandbox: true },
  });
  win.loadFile(path.join(__dirname, 'index.html'));
});
app.on('window-all-closed', () => app.quit());
