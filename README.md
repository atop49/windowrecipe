# WindowRecipe

**桌面操作捕获与 AI 图文教程制作工具**（Windows 桌面应用）

WindowRecipe 把一次桌面操作（点击、输入段、窗口切换）捕获为带截图的步骤草稿，后续迭代将提供 AI 中文初稿、应用内富文本与图片标注精修、确定性预检以及 PDF / HTML / Markdown 导出。

> 当前进度：**迭代一（工程骨架与录制闭环）已完成功能、自动化、性能基准与安装验收**，版本 1.0.0。公开仓库：<https://github.com/atop49/windowrecipe>（分支 `main`，附注标签 `iter-1-recording`）。已可安装并体验“热键录制 → 点击/输入捕获 → 停止生成草稿 → 教程库/回收站 → 只读预览”。收尾补测：点击→截图落盘 P95 **414.03 ms**（优化前 875.67 ms）、现场彩排 **38/38**、安装版干净应用状态彩排 **38/38**；仍待作者本人完成 5 分钟口述彩排，迭代二/三能力（AI 初稿、标注编辑器、导出等）尚未实现，界面中不会出现这些入口。详见 [迭代一记录](docs/iterations/iter-1.md)（§9 收尾补测）与 [测试报告](docs/test-report.md)（§10 收尾补测记录）。

![教程库](docs/evidence/iter-1/02-library-samples.png)

## 目录

- [已实现（迭代一）](#已实现迭代一)
- [尚未实现](#尚未实现)
- [快速开始](#快速开始)
- [使用方式](#使用方式)
- [常见问题与限制](#常见问题与限制)
- [技术架构](#技术架构)
- [开发与测试](#开发与测试)
- [打包发布](#打包发布)
- [数据与隐私](#数据与隐私)
- [课程对齐与交付状态](#课程对齐与交付状态)

## 已实现（迭代一）

| 能力           | 说明                                                                                                                                                                                                                                                                            |
| -------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 全局热键       | 默认 `Control+Alt+R` 开始、`Control+Alt+S` 停止、`Control+Alt+P` 暂停/继续；最小化到托盘仍生效；快捷键设置页支持修改、冲突时保留旧值、恢复默认                                                                                                                                  |
| 托盘与悬浮条   | 主窗口关闭/最小化到托盘；录制时隐藏主窗口，底部出现 460×86 悬浮控制条（计时、步数、补一步、暂停/继续、停止）；停止或失败后自动恢复主窗口                                                                                                                                        |
| 点击触发截图   | 点击时优先经 UIA 助手的原生 GDI 截屏（`capture` 命令）把当前显示器画面落盘为 PNG，失败时回退 `desktopCapturer` 原始分辨率缓冲；同窗口、同按键、48 DIP 内且 1.2 s 内的连续点击合并；1.2 s 后点击收口进入步骤队列。开发机实测点击→落盘 P95 414.03 ms（见[性能](#性能基准与彩排)） |
| 键盘输入段     | 通过 `uiohook-napi` 全局键盘事件按“输入段”聚合（1.5 s 空闲或焦点切换收口）；不逐键截图；密码框永不保存字符；输入段在 3 s 内可附着到最近点击步骤                                                                                                                                 |
| 窗口切换       | 切换前台窗口时生成窗口切换步骤与截图；UIA 辅助进程读取窗口标题、进程名、焦点控件（可能时）                                                                                                                                                                                      |
| UIA 助手       | `resources/UiaHelper.cs` 编译为 `UiaHelper.exe`，由主进程经命名管道调用：只读查询焦点元素、坐标元素、窗口文本，并提供原生 GDI `capture` 截屏落盘                                                                                                                                |
| 截图超时与占位 | 截图 6 s 超时，重试 1 次（间隔 200 ms）；二次失败生成带提示的占位图，可在后续迭代替换                                                                                                                                                                                           |
| 手动补步       | 悬浮条“+ 补一步”生成手动步骤并尝试截取当前屏幕                                                                                                                                                                                                                                  |
| 教程库         | 空库引导、一键加载 2 个示例教程、搜索、全部/草稿/已导出筛选、卡片缩略图、重命名、软删除到回收站、恢复、输入“彻底删除”二次确认                                                                                                                                                   |
| 只读预览编辑器 | 标题行内改名；步骤列表（步骤号、动作、状态、文字来源）；步骤只读预览（截图、自动遮挡预览、文本）；教程与步骤元信息；加载/空/错误状态                                                                                                                                            |
| 数据层         | SQLite（`better-sqlite3`，WAL）+ 7 张表 + 版本化迁移 + 备份与恢复工具；所有写操作走事务与 zod 校验                                                                                                                                                                              |
| 示例数据       | 两套内置示例：`配置 Python 开发环境`（8 步）与 `批量重命名实验报告`（5 步），截图由 `scripts/build-samples.mjs` 生成；示例未修改时复用、修改后加载为新副本                                                                                                                      |
| 打包           | `electron-builder` NSIS 安装包与免安装目录；安装/卸载/已安装副本冒烟通过                                                                                                                                                                                                        |

![编辑器只读预览](docs/evidence/iter-1/03-editor-preview.png)

## 尚未实现

- **迭代二**：Tiptap 富文本编辑（加粗/颜色/高亮/批注）、Konva 图片标注（划线/箭头/矩形/文字/马赛克）、步骤排序/合并/拆分/替换截图、步骤状态机 UI（草稿/已编辑/已确认/人工锁定/版本归档/重新生成本步）、AI 初稿（可配置接口、加密保存 API Key、超时/重试/模板回退/不覆盖人工内容）、教程级 AI 内容；
- **迭代三**：导出 PDF / HTML / Markdown 与离屏烘焙、导出前确定性预检、敏感自查与打码 UI、示例/设置/诊断增强、长时稳定性与故障演练、3 分钟演示视频与最终作品说明文档；
- OCR 辅助打码、诊断包、每日自动备份与恢复属于 P1 可选增强，当前均未实现；
- 迭代二/三历史尚未建立：源码已公开在 GitHub <https://github.com/atop49/windowrecipe>，首次迭代标签 `iter-1-recording` 已推送（见[已知限制](#已知限制与未完成项)）。

> 当前应用中没有 AI 功能入口，也不存在“敬请期待”“假按钮”；未实现的能力不会在界面中展示。

## 快速开始

### 环境要求

- Windows 10/11 x64
- Node.js 24.x、npm 11.x（开发时需要）
- .NET Framework 4.x（Windows 自带；用于 `scripts/build-uia-helper.ps1` 调用 `csc.exe` 编译 UIA 助手）
- 无需单独安装 Rust / Python / Visual Studio

> 在 DeepSeek Harness 的终端中运行 Node/Electron 前请执行 `$env:ELECTRON_RUN_AS_NODE = $null`，否则 Electron 可能按 Node 模式启动而看不到窗口。

### 方式 A：直接安装（推荐给评审/演示）

运行 `release/WindowRecipe-1.0.0-x64-setup.exe`，按安装向导完成。安装包未签名，Windows SmartScreen 可能提示；选择“更多信息 → 仍要运行”。

当前构建位于：

- 安装包：`release/WindowRecipe-1.0.0-x64-setup.exe`
- 免安装目录：`release/win-unpacked/WindowRecipe.exe`

### 方式 B：从源码运行

```powershell
cd D:\个人作品\windowrecipe
$env:ELECTRON_RUN_AS_NODE = $null
npm install
npm run build:uia      # 编译 resources/UiaHelper.exe（源码修改后需要）
npm run dev            # 开发模式启动
```

> `npm install` 可能提示 `electron-winstaller`、`uiohook-napi` 等安装脚本被忽略；本机环境使用已安装的预编译二进制并完成了构建与运行验证。若在新机器遇到 `better-sqlite3` 或 `uiohook-napi` 加载失败，请先确认 Node/Electron 版本与二进制 ABI 匹配，再执行 `npm run build:uia` 与 `npm run verify`。

### 首次启动

1. 主窗口打开后显示空教程库，点击 **加载示例教程** 或 **一键加载全部示例**。
2. 点击示例卡片进入只读预览；点击步骤可在中间区域查看对应截图。
3. 点击右上角 **开始录制**，或按 `Ctrl+Alt+R` 开始。

## 使用方式

### 录制一次操作

1. 按 `Ctrl+Alt+R`（或点击右上角“开始录制”）。主窗口自动隐藏，屏幕底部出现悬浮控制条。
2. 在目标应用中正常点击、输入或切换窗口：
   - 同一区域 1.2 s 内的连续点击合并为一条“点击 N 次”；
   - 键盘输入按输入段合并，1.5 s 空闲后收口；密码框内容不保存；
   - 切换前台窗口会产生“切换到「应用/窗口标题」”的上下文步骤。
3. 按 `Ctrl+Alt+S` 停止（或点悬浮条“停止”）；录制中可按 `Ctrl+Alt+P` 暂停/继续；也可点悬浮条“+ 补一步”手动补充步骤。
4. 停止后主窗口恢复并自动打开刚生成的草稿教程，可逐条查看截图与文字。

### 快捷键

- `Control+Alt+R` 开始录制
- `Control+Alt+S` 停止录制
- `Control+Alt+P` 暂停 / 继续
- 左侧 **快捷键** 页面可修改；修改后立即注册，若已被其他程序占用，旧快捷键保持不变并提示；可一键“恢复默认”或“重试注册”。

### 教程库与回收站

- **教程库**：搜索、按状态筛选、打开教程或重命名。
- **回收站**：移入回收站的教程可恢复；点击“彻底删除”后须在弹窗中输入 `彻底删除` 才能永久删除记录与截图。
- **示例未修改复用**：再次点击“加载示例教程”时，若示例从未被修改，会复用已有副本；若你修改过该示例，会加载一份新副本。

### 数据位置

默认在 `%APPDATA%\windowrecipe`（例如 `C:\Users\<用户名>\AppData\Roaming\windowrecipe`），设置页会显示实际路径。可用环境变量 `WR_USER_DATA_DIR` 覆盖（测试使用）。

- `windowrecipe.db`：SQLite 数据库
- `assets/tutorials/<tutorialId>/<uuid>.png`：原始截图
- `samples/`：加载后的示例资源
- `logs/`：主进程日志
- `backups/`：数据库备份

## 常见问题与限制

### 已知限制与未完成项

1. **AI、标注、导出尚未实现**：属于迭代二/三；当前界面只展示“迭代一预览版”。
2. **现代记事本 / WinUI 输入读取限制**：UIA 助手对普通 Win32 Edit 与可编辑网页（contenteditable）可走“可编辑取值 / ASCII 兜底”；对现代记事本等 UWP 风格控件，TextPattern 读取分支尚未在干净环境复验。若输入控件是密码框或不可信类型，应用宁可显示“未捕获”，也不会保存原文。
3. **安装包未签名**：首次运行可能触发 SmartScreen；无自动更新。
4. **仅支持 Windows 10/11 x64**，未测试多显示器与不同缩放组合；当前开发验收环境为单屏 150% 缩放。
5. **公开 Git 仓库仅有迭代一历史**：公开仓库为 <https://github.com/atop49/windowrecipe>（`main` 分支，默认对所有人可见），包含首次功能提交 `b555b8e`、首轮文档补记 `34b4ba0`、收尾提交 `f185cc8` 与附注标签 `iter-1-recording`（指向 `f185cc8`）；本机 `git` 位于 `C:\Users\王骐\AppData\Local\Programs\Git\cmd\git.exe`（未加入系统 PATH）。本机网络屏蔽 22 端口，故仓库级配置把 `git@github.com:` 重写到 `ssh://git@ssh.github.com:443/` 后推送。迭代二/三的提交与标签尚未产生，课程“≥3 次迭代提交历史”要求仍需后续补齐。
6. **性能只在开发机单屏 150% 场景做了基准**：点击→落盘 P95 414.03 ms（旧路径 875.67 ms），钩子回调内 P99 0.03 ms（键盘）/0.28 ms（左键），均达标；长时录制、多屏/其他缩放、低配机器未测。安装版只在彩排中记录了热键响应与资源采样，未单独重复 P95 基准。
7. **`npmRebuild: false`**：`electron-builder.yml` 关闭了原生模块的现场重建（本机没有 Visual Studio 构建工具）；升级 Electron/Node 后需重新验证 `better-sqlite3`、`uiohook-napi` 的预编译二进制兼容性。
8. **`_work/` 目录**：仓库根下的 `_work/` 是迭代一开发过程中的临时目录（旧 CDP 脚本、日志、测试靶机、安装冒烟产物），已加入 `.gitignore` 且不参与构建；可以删除，不影响应用。
9. **测试范围有限**：E2E、现场彩排与安装版彩排使用合成输入与隔离/干净数据目录；真实密码框、多显示器、长时录制、崩溃恢复、全新 Windows 测试账户/VM 尚未完成。详见 [测试报告](docs/test-report.md)。
10. **键盘输入法**：ASCII 兜底只根据物理键位聚合可打印 ASCII 字符，不处理输入法候选文本/emoji；非 ASCII 输入建议使用可编辑控件的 ValuePattern/TextPattern 读取。
11. **录制悬浮条本身**：悬浮条窗口已设置为不进入截图（`setContentProtection(true)`）并放在屏幕底部；但不同截图方式下是否完全不可见未做跨环境验证；截图仍是整屏（当前显示器）图像，示例中可见桌面其他窗口。
12. **5 分钟人工口述彩排待作者本人执行**：执行单与口播稿在 `docs/evidence/iter-1/rehearsal/5min-rehearsal-script.md`，含签名记录表；AI 自动化彩排不能替代本人出镜/口述。

### 安全与隐私提示

- 应用当前不调用任何网络接口，也不包含遥测。
- 录制模式会捕获当前屏幕并保存在本机；**不要在录制中处理你不想留存在本机的敏感信息**。密码框自动遮挡只在规则与单测层面验证，真实界面未验收。
- 测试录制时请使用可丢弃的测试窗口；详见[迭代记录中的测试事故](docs/iterations/iter-1.md#45-测试过程中的事故与教训必须披露)。

### 调试

- 在 PowerShell 中启动开发或打包副本时，可加 `--remote-debugging-port=9333`（或 9555 等空闲端口），然后在 Node 中用 Playwright `chromium.connectOverCDP('http://127.0.0.1:9333')` 连接主窗与悬浮条进行自动化检查。
- 主窗与悬浮条共享同一渲染入口：`#/` 为主应用，`#/hud` 为悬浮条。

## 技术架构

```text
┌──────────────────────── 渲染层 Renderer（React 19 + TypeScript）────────────────────────┐
│  LibraryPage（教程库/回收站）  EditorPage（只读预览）  SettingsPage（全局热键/信息）      │
│  RecordingHud（#/hud 悬浮条）   Modal / Bits / TutorialCard 等组件                        │
└───────────────────────────────▲─────────────────────────────────────────────────────────┘
                                │ preload contextBridge：window.windowRecipe 白名单 API
┌───────────────────────────────┴─────────────────────────────────────────────────────────┐
│ 主进程 Main（Electron 43 / Node）                                                       │
│  index.ts（窗口、托盘、悬浮条、单实例、CSP、资产协议）   ipc.ts（zod 校验的统一 IPC 契约）│
│  recording/controller.ts（录制状态机、合并、输入段、截图队列、模板）                      │
│  recording/systemAdapter.ts（uiohook-napi + 原生截屏/desktopCapturer 回退 + screen）      │
│  recording/uiaClient.ts + windowsAdapter.ts（C# UIA 助手命名管道客户端、GDI 截屏）        │
│  recording/perf.ts（WR_PERF_LOG 开启时记录钩子回调耗时样本）                              │
│  services/tutorialService.ts · sampleService.ts · hotkeyService.ts                        │
│  db/connection.ts · migrations.ts · repositories（SQLite WAL，7 张表）                     │
└───────────────────────────────▲─────────────────────────────────────────────────────────┘
                                │ child_process 命名管道（UIA 只读查询 / 原生 GDI 截屏）
                      resources/UiaHelper.exe（C# .NET Framework，UIAutomationClient + GDI）
```

### 目录结构

```text
windowrecipe/
├─ src/
│  ├─ main/                 主进程：窗口/托盘/悬浮条、IPC、数据、录制、服务
│  │  ├─ db/                SQLite 连接、迁移、仓储
│  │  ├─ recording/         控制器、系统适配器、UIA 客户端、窗口适配器、性能采样
│  │  └─ services/          教程服务、示例服务、热键服务
│  ├─ preload/              windowRecipe API 注入
│  ├─ renderer/             React 页面与样式（index.html、src/）
│  └─ shared/               契约、常数、错误、zod schema、规则与渲染纯函数
├─ resources/               UiaHelper.cs/exe、图标、示例图片与示例数据
├─ scripts/                 build-uia-helper.ps1、build-samples.mjs
├─ tests/
│  ├─ unit/                 Vitest 单元测试（3 个文件，46 项）
│  ├─ e2e/                  端到端测试与隔离输入靶机
│  ├─ perf/                 点击→落盘与钩子耗时基准（run-perf.mjs、InputInjector.cs）
│  ├─ rehearsal/m1.mjs      现场彩排与安装版干净数据目录彩排（38 项断言）
│  ├─ perf-artifacts/       性能基准输出与 InputInjector.exe
│  └─ e2e-artifacts/        E2E 最近一次输出（截图、last-run.json）
├─ docs/
│  ├─ iterations/iter-1.md  迭代一记录（含偏差、验证、遗留、§9 收尾补测）
│  ├─ test-report.md        测试报告（§6 性能、§10 收尾补测记录）
│  └─ evidence/iter-1/      E2E、perf/、rehearsal/、clean-install/ 截图与结果文件
├─ electron-builder.yml     打包配置（NSIS + 免安装目录）
├─ electron.vite.config.ts  三进程构建配置
└─ package.json
```

### 关键版本

Electron 43.10.0 · React 19.3 · TypeScript 5.9 · electron-vite 6.0 · better-sqlite3 13.2 · uiohook-napi 1.5.5 · zod 4.6 · Vitest 5.1 · Playwright 1.66 · electron-builder 26.18。

## 开发与测试

所有命令在 `windowrecipe/` 目录下执行；如终端里 `Electron` 以 Node 模式运行，先执行 `$env:ELECTRON_RUN_AS_NODE = $null`。

| 命令                              | 作用                                                                                                                                                                                                            |
| --------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `npm run dev`                     | 启动 electron-vite 开发模式（主窗 + 悬浮条）                                                                                                                                                                    |
| `npm run typecheck`               | `tsc --noEmit` 检查主进程与渲染层两套 tsconfig                                                                                                                                                                  |
| `npm run lint`                    | ESLint（TypeScript、React Hooks、依赖边界规则）                                                                                                                                                                 |
| `npm run format` / `format:check` | Prettier 格式化 / 只检查不改写                                                                                                                                                                                  |
| `npm test`                        | Vitest 单元测试（3 个文件，46 项）                                                                                                                                                                              |
| `npm run test:e2e`                | 运行 E2E（Playwright + Electron，37 项断言；需先 `npm run build` 且 `UiaHelper.exe` 已编译）                                                                                                                    |
| `npm run perf`                    | 运行点击→落盘延迟与钩子耗时基准（Playwright + 真实系统输入；可用 `WR_PERF_EXE` 指定可执行文件，默认 `release/win-unpacked/WindowRecipe.exe`，缺失时用开发构建；产物在 `tests/perf-artifacts/`）                 |
| `npm run test:rehearsal`          | 运行现场彩排（38 项断言，默认 `release/win-unpacked/WindowRecipe.exe`；`WR_REHEARSAL_EXE` 可指向安装版，`WR_REHEARSAL_USE_DEFAULT_DATA=1` 使用默认 `%APPDATA%\windowrecipe`，`WR_REHEARSAL_EVID` 指定证据目录） |
| `npm run verify`                  | typecheck + lint + 单测 + 构建（`build` 内会重新编译 UIA 助手）                                                                                                                                                 |
| `npm run build:uia`               | 用 `csc.exe` 编译 `resources/UiaHelper.exe`                                                                                                                                                                     |
| `npm run build`                   | electron-vite 生产构建到 `out/`                                                                                                                                                                                 |
| `npm run package`                 | 构建 + 编译 UIA 助手 + electron-builder NSIS 安装包（`release/`）                                                                                                                                               |
| `npm run package:dir`             | 仅生成免安装目录 `release/win-unpacked/`                                                                                                                                                                        |

根 `package.json` 中未定义针对 Windows 以外平台的脚本；本迭代不承诺跨平台。

### 已执行的验证结果（2026-12-17）

- `npm run verify`：通过（typecheck、lint、46 项单测、生产构建、UIA 助手编译）
- `npm run test:e2e`：37 项断言通过，约 16.5 s；结果在 `docs/evidence/iter-1/last-run.json`
- `npm run package`：通过；生成 `release/WindowRecipe-1.0.0-x64-setup.exe`
- 静默安装 → 已安装副本 CDP 冒烟 → 静默卸载：全部通过
- 收尾补测（见下节）：单测 46 项、E2E 37 项断言、现场彩排 38/38、安装版彩排 38/38、性能基准达标；安装包 SHA-256 `C74681D75D5C5DB501D2CED5760A07A43F48C5E67804DA62D7AA75BC912ADFE5`
- 公开仓库已推送：<https://github.com/atop49/windowrecipe>（`main` 与标签 `iter-1-recording`）
- **仍未完成**：作者本人 5 分钟口述彩排、全新 Windows 测试账户/虚拟机/第二台机器验收、多显示器、真实密码框、长时稳定性、崩溃恢复演练

详细测试范围与局限见 [docs/test-report.md](docs/test-report.md)。

### 性能基准与彩排

| 补测项                                                      | 结果                                                                                                                                          | 证据                                                                      |
| ----------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------- |
| 点击→PNG 落盘（目标 P95 ≤ 500 ms）                          | **P95 414.03 ms**（n=40，2 次预热不计；P50 409.32、P99 418.63、min 395.53、max 421.38）；优化前 `desktopCapturer` 路径 P95 875.67 ms          | `tests/perf-artifacts/perf-result.json`、`docs/evidence/iter-1/perf/`     |
| 钩子回调内耗时（目标 P99 ≤ 20 ms，2000 次键盘 / 42 次点击） | 键盘 P99 **0.03 ms**、左键 P99 **0.28 ms**（含原生截屏同步保存与步骤入库）                                                                    | 同上                                                                      |
| 优化方式                                                    | UIA 助手 `capture` 命令用 GDI `CopyFromScreen` + PNG 保存替代高延迟 `desktopCapturer` 缩略图编码；失败回退原缓冲路径；合并规则与超时/重试不变 | §9.1（[迭代一记录](docs/iterations/iter-1.md#91-性能基准与截图链路优化)） |
| 现场彩排（`release/win-unpacked`）                          | **38/38** 断言通过，29,789 ms；热键响应 50 / 18 / 39 / 41 ms；录制中内存均值 588.4 MB、CPU 约 0.3% 整机                                       | `docs/evidence/iter-1/rehearsal/`                                         |
| 安装版干净应用状态彩排                                      | **38/38** 断言通过，28,516 ms；热键 48 / 27 / 22 / 55 ms；录制中内存均值 583.4 MB、CPU 约 0.3% 整机；默认数据目录，`dataDirMode=app-default`  | `docs/evidence/iter-1/clean-install/`                                     |
| 5 分钟人工口述彩排                                          | **待作者本人执行**（执行单、口播稿与签名记录表已准备）                                                                                        | `docs/evidence/iter-1/rehearsal/5min-rehearsal-script.md`                 |

基准口径：开发机 Windows 11 x64（i9-14900HX、约 16 GB、32 逻辑核、单屏 2560×1600 @150%）、Electron 43.10.0、Node 24.22.1、开发构建（`isPackaged:false`）；输入为向隔离靶机注入的合成系统级事件，不是物理鼠标；计时终点为 PNG 已写盘、步骤入库完成。仅代表该环境，不代表多屏/低配/长时录制。安装版彩排使用安装目录内应用和默认 `%APPDATA%\windowrecipe`（前置已备份并移出开发数据），结束后清理默认数据目录并保持安装状态。

## 打包发布

```powershell
$env:ELECTRON_RUN_AS_NODE = $null
npm run verify
npm run package
```

- 打包配置在 `electron-builder.yml`：`appId=dev.windowrecipe.app`、`productName=WindowRecipe`、`artifactName=WindowRecipe-${version}-${arch}-setup.${ext}`；NSIS 为每用户安装（`perMachine: false`，可自选目录），中文安装向导。
- `electronDist: node_modules/electron/dist`：直接复用 `npm install` 已安装的 Electron 运行时，打包阶段不再联网下载 Electron 压缩包，离线或 GitHub 下载受限时也能稳定产出安装包，版本与开发时一致。
- 版本号在 `package.json`（当前 1.0.0）。
- 可选环境变量（本机网络访问 GitHub 受限时）：
  - `ELECTRON_MIRROR=https://npmmirror.com/mirrors/electron/`
  - `ELECTRON_BUILDER_BINARIES_MIRROR=https://npmmirror.com/mirrors/electron-builder-binaries/`
  - `CSC_IDENTITY_AUTO_DISCOVERY=false`（未配置证书时跳过签名）
- 安装包未签名；公开分发前请自行签名并做好 SmartScreen 提示说明。
- 打包会同时重新编译 `resources/UiaHelper.exe`（需要 .NET Framework 4.x 的 `csc.exe`）。
- 不执行原生模块源码重建（`npmRebuild: false`），以减少缺少 VS 工具链时的构建失败；代价是升级 Electron 后必须预先验证 `better-sqlite3`、`uiohook-napi` 是否有匹配 ABI 的预编译包。

## 数据与隐私

- 所有教程与截图默认只保存在本机用户数据目录；当前版本不访问网络。
- 密码框不保存字符；输入段摘要上限 200 字；不保存全量按键日志。
- 录入测试时请使用自建/可丢弃的窗口；不要用用户已打开的应用作为“靶机”。 E2E 使用临时 `WR_USER_DATA_DIR`，不污染日常数据。
- 软删除（回收站）保留记录与截图，恢复可还原；彻底删除会删除记录与对应图片文件（`safeDeleteFile` 仅允许删除数据目录内的资产路径）。

## 课程对齐与交付状态

| 课程要求                                                           | 当前（迭代一）状态                                                                                                                                                                                      |
| ------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Windows 桌面应用、界面有设计感                                     | 已有可安装桌面应用；迭代一界面使用墨绿/米白/橙色品牌色与三栏布局（见证据截图）                                                                                                                          |
| 全局快捷键录制 + 托盘常驻                                          | 已实现并实测（合成热键）                                                                                                                                                                                |
| 点击触发截图、快速连点合并                                         | 已实现；单测覆盖合并规则，真实录制与 E2E 覆盖点击触发截图                                                                                                                                               |
| AI 核心初稿 / 模板回退                                             | **未开始（迭代二）**；迭代一仅有本地模板与 `ai_state` 字段，无 AI 调用、界面无 AI 入口                                                                                                                  |
| 人工精修（富文本/标注/步骤操作）                                   | **未开始（迭代二）**；当前仅只读预览与标题改名                                                                                                                                                          |
| 预检与 PDF / HTML / Markdown 导出                                  | **未开始（迭代三）**                                                                                                                                                                                    |
| 示例数据一键加载                                                   | 已实现，2 个示例                                                                                                                                                                                        |
| 失败不阻塞 / 人工内容不被覆盖                                      | 就迭代一范围：截图失败占位、输入未知降级、录制失败恢复主窗；完整 AI 条件写回/人工锁定在迭代二实现并验证                                                                                                 |
| ≥3 次迭代与 Git 提交历史                                           | **部分满足**：公开 GitHub 仓库 <https://github.com/atop49/windowrecipe> 含迭代一完整历史（`b555b8e`、`34b4ba0`、`f185cc8`）与标签 `iter-1-recording`（指向 `f185cc8`）；迭代二/三的提交与标签待后续完成 |
| 录制性能与验收证据                                                 | **本机通过（有边界）**：点击→落盘 P95 414.03 ms、钩子 P99 0.03/0.28 ms；现场彩排与安装版干净应用状态彩排均 38/38；人工 5 分钟口述彩排待本人执行；全新 Windows 账户/VM 未验收                            |
| 五件套（安装包、源码仓库、≤3 分钟视频、AI 使用说明、作品说明文档） | 安装包与公开源码仓库（<https://github.com/atop49/windowrecipe>）已具备；视频、最终说明文档、AI 使用说明尚未定稿（当前有 132 页开发方案 + 一页纸，位于仓库上一级目录）                                   |

### 课程交付物现状

- 安装包：`release/WindowRecipe-1.0.0-x64-setup.exe`（迭代一版本，不代表最终作品）
- 公开源码仓库：<https://github.com/atop49/windowrecipe>
- 开发方案（132 页 PDF / Word）与一页纸：位于 `D:\个人作品\`（仓库上一级）
- 迭代一记录：[docs/iterations/iter-1.md](docs/iterations/iter-1.md)
- 测试报告：[docs/test-report.md](docs/test-report.md)
- 证据：E2E 与收尾补测见 [docs/evidence/iter-1/](docs/evidence/iter-1/)（`perf/`、`rehearsal/`、`clean-install/`）
- 5 分钟人工彩排执行单：[docs/evidence/iter-1/rehearsal/5min-rehearsal-script.md](docs/evidence/iter-1/rehearsal/5min-rehearsal-script.md)（待作者本人执行）
- 演示视频、AI 使用说明、最终作品说明文档：待迭代二/三完成后制作
