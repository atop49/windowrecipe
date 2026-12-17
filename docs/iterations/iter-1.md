# 迭代一记录：工程骨架与录制闭环

| 项目 | 内容 |
| --- | --- |
| 迭代目标 | 打通“热键开始 → 捕获 → 截图合并 → 停止 → 教程草稿 → 教程库”的纵向切片（M1 录制可回放） |
| 时间 | 2026-12-17 |
| 版本 | 1.0.0（迭代一开发版） |
| 代码状态 | 源码 + 本地构建 + 公开 GitHub 仓库 <https://github.com/atop49/windowrecipe>（分支 `main`；附注标签 `iter-1-recording` 指向收尾提交 `f185cc8`）；本地 `git` 位于 `C:\Users\王骐\AppData\Local\Programs\Git\cmd\git.exe`（未加入 PATH） |
| 对应方案 | `../WindowRecipe 开发方案与实施计划 V1.0.pdf` 第 6 章 6.3 节（I1-01～I1-09）、6.8 节（DoD） |

> 本记录遵循“只写做过并有证据的事”。未执行或未通过的检查在文中单独标明；测试结论来自本机自动化与合成输入走查，不等同于干净测试机上的完整人工验收。

> **阅读顺序说明（2026-12-17 17:48 更新）**：第 1–8 节保留首轮收口时的记录，其中“44 项单测、性能未测、人工彩排未做、干净环境未验收、测试报告为旧值、尚未配置公开远端”等表述均为当时事实。15:20 之后完成的性能基准、原生截图优化、自动化现场彩排、干净应用状态安装验收、文档同步与 Git 收尾补记统一写在本节之后的 **§9 收尾补测记录**；17:46 经用户授权创建公开仓库并推送 `main` 与标签（§9.7）。最终状态以 §9 与 `docs/test-report.md` §10 为准，原始段落不静默改写。

## 1. 迭代范围与完成状态

| 任务 | 计划内容 | 状态 | 实际交付 / 说明 |
| --- | --- | --- | --- |
| I1-01 工程骨架 | electron-vite + React + TS + 四入口；契约、错误模型、规则、单测；迁移与仓储；IPC 契约 | **完成** | Electron 43.10.0 + React 19 + TypeScript + electron-vite 6 工程、共享契约、错误模型、规则与单测、迁移与仓储、IPC 契约全部完成；`dev` / `build` / `typecheck` / `lint` / `test` / `test:e2e` / `package` 脚本可用；收尾时已初始化本地 Git 仓库并提交。`bake` 离屏入口属迭代二，本迭代未建（不属 I1 范围）。 |
| I1-02 共享契约与纯函数 | zod schema、稳定错误码、渲染规则纯函数、输入/密码/模板规则、单测 | **完成** | 见 `src/shared/`；shared 层单测 19 项通过。 |
| I1-03 数据层 | SQLite（WAL）、7 张表迁移、备份、教程/步骤/会话仓储、示例服务 | **完成** | 7 张表 + `settings` 表；数据层单测 7 项通过；开发实例已完成真实读写。 |
| I1-04 宿主与热键 | 单实例、主窗口、托盘、隐藏/恢复、全局热键注册与冲突、快捷键设置 | **完成** | 主窗口单实例与最小尺寸；托盘菜单随录制状态刷新；三个全局热键可修改、应用、冲突时保留原键并可一键恢复默认；录制时隐藏主窗口、停止或失败时恢复。托盘为静态三色资源，未做运行期动态换图标。 |
| I1-05 输入捕获与 UIA 助手 | `uiohook-napi` 适配、事件队列、C# UIA 助手、前台窗口与编辑焦点查询、多屏/DPI | **完成（有边界）** | `uiohook-napi` 事件归一化 + 队列；`resources/UiaHelper.cs` 及其编译脚本；主进程经命名管道查询；失败时降级 ASCII 输入兜底。contenteditable 兜底已实测。收尾阶段助手新增原生 GDI 截屏命令（见 §9.1），并记录钩子耗时的性能采样。现代记事本 / WinUI Document 的 UIA TextPattern 路径未在干净环境复验（见 §4、§9.5）。 |
| I1-06 录制控制器 | 五态、点击触发截图、1.2 s / 48 DIP 合并、1.5 s 空闲收口、3 s 输入附着、密码与自动遮挡、截图占位/替换、手动补步、模板 | **完成** | 五态 `idle/recording/paused/stopping/error`；操作与生成在队列中串行执行；截图 6 s 超时并重试 1 次（见 §3.3），二次失败才生成占位；收尾阶段优先使用原生 GDI 截屏（失败回退 `desktopCapturer` 缓冲），见 §9.1；`recording` 单测 20 项通过；E2E、现场彩排与安装版彩排均实际录出带截图的步骤。 |
| I1-07 教程库与示例 | 卡片、搜索、状态筛选、回收站、彻底删除确认、首次引导、示例加载 | **完成** | 教程库搜索与全部/草稿/已导出筛选、重命名、软删除、回收站恢复、彻底删除二次确认；示例一键加载（未修改复用、已修改复制副本）。E2E 已验证空态、加载、改名、删除、恢复、彻底删除全程。 |
| I1-08 编辑器只读骨架 | 三栏骨架、步骤列表、只读步骤预览、资产读取、加载/空/错误态 | **完成（只读预览版）** | 编辑器顶栏显示教程标题（可直接改名并保存）、步骤列表、步骤只读预览（截图经 `wr-asset://` 读取，标注由共享规则在画布预览）、元信息面板；完整富文本/标注编辑、确认状态机与导出留迭代二/三。界面中已标注“迭代一预览版”。 |
| I1-09 验证、记录与打包 | 单测、E2E、打包配置、NSIS 安装包、README、迭代记录、标签 | **完成（自动化与性能达标；人工口述彩排待本人；公开远端已配置）** | 首轮收口：单测 44 项、E2E 37 项断言、`npm run verify` 与 `npm run package` 成功、NSIS 安装/冒烟/卸载通过（§4）。收尾补测：单测 **46 项**通过、E2E 37 项断言通过、现场彩排 **38/38** 通过、安装版干净数据目录彩排 **38/38** 通过、性能基准 P95 **414.03 ms**（旧路径 875.67 ms）、`npm run verify` 与 `npm run package` 成功；Git 仓库已提交收尾改动并把标签 `iter-1-recording` 指向收尾提交（§9）；公开仓库 <https://github.com/atop49/windowrecipe> 的 `main` 与标签已推送（§9.7）。**未做**作者本人 5 分钟口述彩排与全新 Windows 用户/VM 验收。 |

**完成度口径（截至 §9 收尾）：** 9 项任务均已完成主体交付并通过本机自动化/性能/彩排验证；其中 I1-05 存在已知输入边界，I1-09 中的人工口述彩排、全新 Windows 测试账户/VM 仍待作者本人或后续迭代补齐（见 §9.5）；公开 GitHub 仓库与迭代一标签已推送。迭代一可按“功能与自动化验证通过，人工口述彩排待本人执行”对外描述，不应声称已完成全部课程最终验收。

## 2. 交付内容

### 2.1 用户可感知功能

1. **教程库**：空库引导、一键加载两个内置示例、搜索、状态筛选、教程卡片、重命名、软删除到回收站、恢复、输入确认词后彻底删除。
2. **全局录制**：应用内按钮或全局热键开始（默认 `Control+Alt+R`）；录制中主窗口隐藏、屏幕底部出现 460×86 无边框悬浮控制条（录制中 / 已暂停、计时、步数、补一步 / 暂停继续 / 停止）。停止（默认 `Control+Alt+S`）或暂停（默认 `Control+Alt+P`）为全局热键；进入“停止中”后阻止重复触发。
3. **捕获**：全局鼠标点击触发截图与步骤，同一窗口、同一位置 48 DIP 内、1.2 s 内的连续左键点击合并为“点击 N 次”；键盘输入按输入段聚合；窗口切换产生带窗口标题的上下文步骤；密码框不保存字符，截图中的密码框区域自动加遮挡标注；截图超时有重试与占位。
4. **悬浮条“补一步”**：手动补充步骤（标题 + 可选说明），同时尝试截取当前屏幕，截图失败则占位。
5. **录制结束回放**：停止后自动打开新生成的草稿教程，可在步骤列表中切换查看截图与文字。
6. **快捷键设置**：独立快捷键页可查看注册状态、修改并应用全局热键、按键冲突提示、恢复默认、查看数据目录。
7. **隐私与本地优先**：截图、教程数据库全部保存在本机用户数据目录；应用不使用云服务；渲染层通过 `window.windowRecipe` 白名单 API 访问主进程。

### 2.2 代码与资源清单

- 主进程：`src/main/index.ts`（窗口/托盘/悬浮条/单实例/内容安全策略）、`src/main/ipc.ts`、`src/main/paths.ts`、`src/main/settings.ts`
- 数据层：`src/main/db/connection.ts`、`migrations.ts`、`rows.ts`、`tutorialRepository.ts`、`stepRepository.ts`、`sessionRepository.ts`、`ids.ts`
- 录制：`src/main/recording/controller.ts`、`keys.ts`、`systemAdapter.ts`、`windowsAdapter.ts`、`uiaClient.ts`、`perf.ts`（仅在 `WR_PERF_LOG` 开启时写入性能样本）
- 服务：`src/main/services/tutorialService.ts`、`sampleService.ts`、`hotkeyService.ts`
- 共享：`src/shared/`（契约、常量、错误、zod schema、合并/输入/坐标/密码遮挡/模板/富文本与渲染纯函数）
- 预加载：`src/preload/index.ts`（`windowRecipe` 白名单 API）
- 渲染层：`src/renderer/src/`（`App.tsx`、`components/`、`lib/format.ts`、`styles.css`）
- 资源：`resources/UiaHelper.cs` + `resources/UiaHelper.exe`（由 `scripts/build-uia-helper.ps1` 编译，收尾后含 `capture` 截屏命令）、两个示例的截图与 JSON、应用与托盘图标
- 自动化：`tests/unit/shared.test.ts`、`db.test.ts`、`recording.test.ts`；`tests/e2e/run-e2e.mjs` 与 `tests/e2e/fixtures/input-target/`；`tests/perf/`（性能基准）；`tests/rehearsal/m1.mjs`（现场与安装版彩排）
- 证据：`docs/evidence/iter-1/`（首轮 E2E 5 张截图与 `last-run.json`；`perf/`、`rehearsal/`、`clean-install/`），汇总见 §9.6

### 2.3 数据库

迁移版本 2；表：`tutorials`、`recording_sessions`、`steps`、`step_revisions`、`ai_runs`、`export_jobs`、`settings`。连接使用 `journal_mode=WAL`、`foreign_keys=ON`、`busy_timeout=5000`。截图存 `assets/tutorials/<tutorialId>/<uuid>.png`，数据库只存相对路径。

## 3. 关键技术决定与迭代中的调整

| 决定 | 原因 | 影响 |
| --- | --- | --- |
| Electron 43 + React 19 + TypeScript，不采用 Tauri | 开发机无 Rust 工具链；全局钩子、截图、托盘、离线 HTML/PDF 导出在 Node 侧实现更可控；通过 `shared / main / adapter` 隔离平台能力 | 安装包约 100 MB；后续可替换单个适配器 |
| 全局输入使用 `uiohook-napi` | 跨显示器的全局键鼠事件；纯 Node/原生模块，Electron 43 预编译加载正常 | 不记录可打印按键原文；仅密码/未知焦点下禁用输入摘要 |
| UIA 读取用独立 C# 助手 | 主进程 JS 直接读取 UIA 能力有限；.NET Framework 4.x 的 `csc.exe` 系统自带，无额外 SDK | 引入命名管道与 6 个只读命令；C# 侧只读，不写任何数据 |
| UIA 助手扩展为 Edit/Document + TextPattern 取值 | 现代记事本等控件的正文没有 ValuePattern；首次真实录制时输入段丢失，只能显示“未知” | 保留 `!isPassword` 守卫；仍不读取密码框字符；未扩大为任意容器控件（曾尝试，导致 contenteditable 被误判为可编辑、ASCII 兜底失效，已回退源码并重新编译） |
| **截图超时从 3 s 调整为 6 s，失败时重试 1 次（间隔 200 ms）** | 开发机在 DXGI 首帧/系统繁忙时点击后的截图偶发超过 3 s；3 s 超时会落下空白占位，违背“点击触发截图”的主链路 | 参数同步到方案文档：`SCREENSHOT_TIMEOUT_MS = 6000`、`SCREENSHOT_MAX_ATTEMPTS = 2`；二次失败才截占位图并可稍后替换；E2E 与真实录制多轮未再出现超时占位 |
| 截图读取使用 `desktopCapturer` 的显示器原始分辨率图 + `screen` 坐标，按 150% 缩放换算为物理像素 | 本机 150% 缩放、多显示器；`desktopCapturer` 返回物理像素 | 分辨率不匹配时拒绝截图；步骤记录 `image_width/image_height` 与物理坐标标注 |
| 安全边界：渲染层无 Node、内容安全策略禁止远程脚本 | 渲染层只显示本地内容；主进程负责文件系统与系统能力 | 生产构建 `contextIsolation=true`、`sandbox=true`、`nodeIntegration=false`；`wr-asset://assets/...` 只提供本地图片 |
| 移除未使用的 `active-win` 原生依赖 | 迭代一已用 C# 助手获取前台窗口；保留它会让 electron-builder 触发 node-gyp 源码重建并因缺少 VS 生成工具失败 | 删除依赖与回退代码；`electron-builder.yml` 设置 `npmRebuild: false`，并使用当前预编译的 better-sqlite3 / uiohook-napi 二进制 |
| 首次运行等使用本地模板，AI 属迭代二 | 按计划 I1 范围，先完成本地闭环；AI 作为核心能力将在 I2 接入 | 本迭代无任何 AI 调用；`ai_runs` 表与 `ai_state` 字段已就绪 |

### 3.1 迭代中修复的缺陷（摘要）

- 输入段附着：`attachInput` 依赖录制控制器持有的最近点击，若文本输入在 1.2 s 点击合并窗口之后发生，应作为独立输入段；E2E 确认输入段步骤可独立生成。
- `lastFinishedTutorialId` 在一次录制后持续存在，导致用户回到教程库时又自动跳回旧教程：停止时在控制器内部设置，前端读取后立即清理，避免循环跳转。
- 托盘菜单“继续录制”的类型与刷新；暂停/继续切换文案与图标状态。
- E2E 中 C# 结构体 `WRECT2` 与 PowerShell 类型 `WRect2` 仅大小写不同，改名为 `WrRectApi`。
- `npm run lint` 初次 189 个错误主要为缺少 Node/浏览器全局变量声明，补充 `globals` 配置并修复 4 处真实规则问题（未用变量、`prefer-const`、控制字符正则等），现已通过。

## 4. 验证证据

> 本节表格是 15:00 首轮收口的快照（单测 44 项、性能未测、未做现场彩排/干净应用状态验收）；收尾阶段的补测结果、46 项单测、性能数字与安装包新哈希见 §9。

### 4.1 自动化检查（2026-12-17）

| 检查 | 命令 / 方式 | 结果 |
| --- | --- | --- |
| 类型检查 | `npm run typecheck` | 通过（node + web 两套 tsconfig，0 错误） |
| 代码规范 | `npm run lint` | 通过（0 错误 0 警告） |
| 单元测试 | `npm test`（Vitest） | **3 个文件，44 项通过**：shared 19、db 7、recording 18 |
| 构建 | `npm run build`（electron-vite） | 通过，生成 `out/main`、`out/preload`、`out/renderer`，`UiaHelper.exe` 编译成功 |
| E2E | `npm run test:e2e` | **37 项断言通过**，结果文件 `tests/e2e-artifacts/last-run.json`，约 16.5 s（见 §4.2） |
| 一键验证 | `npm run verify` | 通过（类型检查 + lint + 单测 + 构建） |
| 安装包构建 | `npm run package` | 通过，生成 `release/WindowRecipe-1.0.0-x64-setup.exe`（约 126.6 MB，未签名） |
| 已打包副本冒烟 | 对 `release/win-unpacked/WindowRecipe.exe` 以 `--remote-debugging-port` + CDP 驱动 | 通过：`isPackaged === true`，加载示例成功，教程列表 2 本、5 步、首步含截图 |
| 安装 / 卸载冒烟 | 静默安装到临时目录 → 启动已安装副本做同样 CDP 冒烟 → `Uninstall WindowRecipe.exe /S` | 通过：安装退出码 0、冒烟通过、卸载退出码 0 且安装目录删除 |

> 统计口径：44 项单测 + 37 项 E2E 断言是自动化检查数量，不是“人工验收项”。E2E 的“录制”通过应用自身 API 开始/停止，并使用系统级合成输入（`mouse_event`、`SendKeys`、`keybd_event`）驱动独立测试窗口 `tests/e2e/fixtures/input-target`；**不是人工物理点击**。

> 收尾复验：在最终源码（含 lint 配置与等价重构）上重新执行 `npm run verify` 与 `npm run package` 均成功；用新生成的 `release/win-unpacked/WindowRecipe.exe` 配合独立临时数据目录再次执行 CDP 冒烟，输出 `PACKAGED SMOKE PASSED`（`isPackaged: true`、教程 2 本、首教程 5 步且含截图）。最终安装包 SHA-256：`B6FA5D5633849F8B08528E8E490DB92D44D2E893066E2962C9653C9E95917DAD`。

### 4.2 E2E 覆盖范围（37 项断言）

- 隔离的用户数据目录与单实例启动；
- 空教程库呈现空状态、侧栏导航；
- 一键加载两个示例 → 卡片、计数、摘要正确；
- 打开 Python 示例 → 8 步、只读编辑器渲染、截图加载（`naturalWidth > 0`）；
- 修改标题并保存 → 列表同步；
- 快捷键设置页 → 三个热键均已注册，显示默认组合；
- 重命名示例并移入回收站 → 恢复 → 再次删除并输入确认词彻底删除；
- 从教程库用 `recording.start()` 开始录制 → 主窗口隐藏、悬浮条出现；
- 在隔离测试目标窗口中点击并键入 `hello world` → 停止后自动打开录制草稿，出现含 `hello world` 的输入摘要与真实截图；
- 停止后主窗口恢复、应用仍可继续操作。

E2E 证据：`docs/evidence/iter-1/01-library-empty.png` ～ `05-recording-editor.png`。

### 4.3 手工 / 半自动验证记录

| 场景 | 方式 | 结果 |
| --- | --- | --- |
| 首次启动、示例加载、编辑器预览、快捷键页 | 开发实例（Electron 调试端口 9333）经 CDP 操作并截图 | 正常；UI 截图见 `_work/shot-*.png`（工作文件） |
| 全局热键开始/停止录制 | 向系统发送 Ctrl+Alt+R / Ctrl+Alt+S（`keybd_event`） | 主窗口隐藏、悬浮条出现；停止后自动进入录制草稿（1 个手动补步） |
| 在测试目标窗口中真实键入 | 自建 Electron 测试窗口 820×520，点击正文后键入 `hello world`，再按全局热键停止 | 生成“切换到…/点击并输入…”步骤，`inputKind=ascii`、`inputSummary="hello world"`，含真实截图；测试教程随后清理 |
| 手动补步 | 悬浮条“+ 补一步”提交说明 | 生成 `manual` 步骤并附当前屏幕截图（输入框获得焦点，截图为遮挡后的桌面） |
| 窗口标题捕获 | 上述测试窗口的切换步骤 | 标题为“WindowRecipe 输入测试目标”；UI 自动化显示其物理像素窗口 |
| 已安装副本 | 安装后启动并 CDP 冒烟 | 通过（见 §4.1） |
| 暂停 / 继续、手动步骤、快捷键冲突、热键禁用 | 单元测试 / 评审走查 | 暂停/继续与热键冲突有单测；**未进行完整人工端到端操作验证** |
| 多显示器 / 不同缩放 / 高分屏 | — | **未验证**（本机仅单屏 150% 场景被间接覆盖） |
| 性能：点击→截图落盘 P95 ≤ 500 ms、2000 次钩子回调 P99 ≤ 20 ms、内存/CPU 上限 | — | **未测量**，仅单元测试覆盖队列与设计预算，不可视为达成 |
| 现代记事本 / WinUI 输入、UWP、终端、密码框实际输入 | UIA 助手冒烟与首次真实录制（合成输入） | 现代记事本窗口可被识别为前台窗口、标题/进程可读；输入字符在该次记录中**未能读取**（见 §4.4）。密码框自动遮挡只有单测与规则验证，**未在真实密码框中验证** |
| 崩溃 / 断电 / 占位截图替换 | 单测（占位生成与替换规则） | 规则通过；真实进程崩溃恢复**未演练** |

### 4.4 已知问题、限制与未完成项

1. **现代记事本 / WinUI 输入读取限制**：开发实例第一次在真实记事本窗口录制时，UIA 助手取得焦点元素但未返回可编辑控件（无 ValuePattern），因此“输入段”记录为空并显示“未捕获”。现已增加 TextPattern 读取（仅 Edit/Document 类型且非密码），但尚未在干净环境中复验。普通 contenteditable、Win32 Edit 走 ASCII 兜底可用；在无法读取文本的控件中仍能记录“未知输入”，但无法保证生成内容描述。
2. **权限与快捷键冲突**：全局热键注册失败时会保留旧键并提示；若三个默认键均被占用，应用会提示冲突，用户可在设置页修改。未做键盘布局差异测试。
3. **未签名安装包**：首次运行可能出现 SmartScreen 提示；无自动更新。
4. **项目体积与依赖**：Electron 安装包约 100 MB；`npmRebuild:false` 依赖当前 Node/Electron ABI 的预编译二进制，未来升级 Electron 或 Node 版本时需重新验证 better-sqlite3 与 uiohook-napi 的兼容性。
5. **保留的界面/数据**：编辑器仅只读预览；富文本样式编辑、图片标注、确认状态机 UI、AI 初稿、导出与预检均在后续迭代；`scripts` 里暂无 `bake` 入口。
6. **平台**：仅 Windows 10/11 x64；macOS/Linux、移动端未支持。
7. **数据现状**：开发实例默认用户数据目录为 `C:\Users\王骐\AppData\Roaming\windowrecipe`，其中保留了加载的两个示例（`tut_x7qaktkowuae` 配置 Python 开发环境、`tut_n533kugi9mra` 批量重命名实验报告）。录制测试产生的教程已清理；E2E 使用独立临时数据目录，不影响该目录。
8. **仓库与版本**：公开 GitHub 仓库 <https://github.com/atop49/windowrecipe>（`main` 分支）已建立并推送，迭代一附注标签 `iter-1-recording` 指向收尾提交 `f185cc8`；本地 `git` 位于 `C:\Users\王骐\AppData\Local\Programs\Git\cmd\git.exe`，未加入系统 PATH。课程要求的公开源码链接已具备。
9. **课程交付物未齐**：演示视频（≤3 分钟）、最终作品说明文档（Word/PDF 终稿）、AI 使用说明、干净环境验证清单尚未完成；当前已有的是方案文档（132 页 + 一页纸）、可运行源码、安装包与本迭代记录。

### 4.5 测试过程中的事故与教训（必须披露）

迭代一调试早期，我们曾在用户已有会话中启动记事本（`run_all.bat`）并输入测试文本 `hello world`、随后为清理测试进程结束了该记事本实例。它并非应用创建的隔离测试窗口，用户在该窗口里**可能未保存的内容可能因此丢失**。之后我们：
- 改用自建、独立 profile 的测试窗口 `tests/e2e/fixtures/input-target`（不触碰用户任何现有窗口）；
- E2E 使用独立临时 `userData` 目录与 `WR_USER_DATA_DIR`；
- 后续录制试验用后即清理测试教程；
- 对“自动输入/关闭外部应用”的操作只针对自建实例。

教训：桌面自动化测试绝不能把用户正在使用的应用当作“测试靶机”；录制类工具的测试要优先使用可丢弃的隔离窗口和隔离数据目录。

## 5. 数据与隐私

- **本地存储位置**：`%APPDATA%\windowrecipe`（可由 `windowRecipe.app.info()` 查询，E2E 用 `WR_USER_DATA_DIR` 覆盖）。数据库 `windowrecipe.db`、`assets/tutorials/`、`logs/`、`backups/` 均在此目录内。
- **截图**：`desktopCapturer` 原始分辨率截图存为 PNG；数据库存相对路径；示例图片随应用打包在 `resources/samples/`，首次加载时复制到数据目录。
- **按键与密码**：不保存可打印按键序列；密码框不保存字符，输入摘要固定为“密码已隐藏”或空；密码框检测失败时宁可把输入段记为“未捕获”，也不保存原文。
- **网络**：迭代一没有任何网络调用；后续 AI 接入仍将坚持“只上传事件摘要，不上传截图”。
- **无遥测 / 无自动上传**。
- **手动删除**：彻底删除会删除教程的数据库记录、步骤与对应截图文件（回收站中的软删除保留文件与记录，可恢复）。

## 6. 与方案的偏差记录

| 方案 | 实际 | 原因 / 后续 |
| --- | --- | --- |
| 截图为 3 s 超时、失败立即占位 | 6 s 超时 + 重试 1 次（200 ms 间隔） | DXGI 首次截帧偶发超过 3 s；已同步方案文档 §5.1 / §5.9 / §6.3 / §7.x 对应文字 |
| 计划中“四入口含离屏烘焙窗口” | 只建了主窗、悬浮条两个 BrowserWindow | 烘焙入口在 I2 导出时再建，不预先放空壳 |
| 迭代一包含“资产未就绪时的占位图” | 已实现占位生成与替换规则；真实崩溃恢复未演练 | 占位截图用本地生成 PNG；崩溃恢复列入二轮稳定性演练 |
| 计划 I1 含 Git 仓库与 `iter-1-recording` 标签 | **已补建并公开** | 收尾时发现本机已装有 Git 2.56.0（`C:\Users\王骐\AppData\Local\Programs\Git\cmd\git.exe`，未加入 PATH）；已初始化 `main` 分支、提交迭代一代码与文档并创建标签 `iter-1-recording`。17:46 经用户授权创建公开仓库 <https://github.com/atop49/windowrecipe> 并推送 `main` 与标签。迭代二/三的提交与标签仍待后续。 |
| 托盘三态图标 | 单套静态图标 + 动态菜单/状态文案 | 视觉可接受；如需严格按方案可后续补三套图标 |
| 计划编辑器为只读预览 | 另允许修改教程标题（仅标题） | 低风险的用户需求，不改变“预览”范围 |
| I1 验证包含完整 M1 现场走查与性能基准 | 自动化 44 + 37 项通过；性能未测、未做完整人工 5 分钟彩排 | 列入下一迭代前的收尾任务与测试报告 |

## 7. M1 出口评审与遗留事项

> 本节是 15:00 首轮评审的快照；其中第 2、3 条与性能测量已在收尾阶段部分或全部补测，结论见 §9。

**M1（录制可回放）中已具备的证据**
- 从空库加载示例并打开；从开始录制到停止回放形成草稿；记录含真实截图与输入汇总步骤（连点合并规则由单测覆盖）；手动补步；快捷键设置；回收站全流程；打包、安装、卸载、已安装副本冒烟；以上均有自动化或半自动记录。

**M1 尚未覆盖 / 需在二轮补做的出口条件**
1. ~~创建 Git 仓库，按迭代打标签~~ **已在收尾补建并公开**：公开仓库 <https://github.com/atop49/windowrecipe>、首次提交 `b555b8e` 与标签 `iter-1-recording`（指向收尾提交 `f185cc8`）已推送；迭代二/三的提交与标签（`iter-2-*`、`iter-3-*`）仍待后续完成。
2. 安排一次完整人工 5 分钟 M1 彩排：热键开始（隐藏/托盘状态）→ 点击合并 → 输入汇总 → 暂停/继续 → 补一步 → 停止 → 取消自动跳转 → 回收站恢复/彻底删除，并记录性能数据（点击→落盘 P95、钩子回调耗时、CPU、内存、热键响应）。
3. 在干净 Windows 10/11 测试账户或虚拟机上安装、录制、卸载走查；确认 SmartScreen 提示文案。
4. 增加至少一条真实密码框输入与 UWP/现代记事本 TextPattern 的验证用例；对钩子失效、截图失败给出可演示的降级提示。
5. 为编辑器/教程库补充加载、错误、空状态截图；将 `docs/screenshots` 的界面截图用于最终作品说明文档。

**下一迭代（I2）建议顺序**
1. 按迭代继续提交并推送新标签（`iter-2-*`、`iter-3-*`），并处理本轮剩余的人工口述彩排与干净环境验证；
2. 富文本编辑器（Tiptap）与 Konva 标注层：划线、箭头、矩形、文字、马赛克、不透明遮挡，保存为 JSON；
3. 步骤操作：上移/下移、合并、拆分、替换截图；步骤状态机 `ai_draft → edited → confirmed` 的 UI 交互；
4. AI 草稿：可配置 Base URL / 模型 / API Key（DPAPI 加密）、超时与重试、条件写回、模板回退、运行记录；不覆盖人工编辑；
5. 导出与确定性预检：PDF / HTML / Markdown，离屏烘焙，服务端复检；
6. 文档与演示：迭代二记录、测试报告补测、3 分钟演示视频脚本与录屏。

## 8. 证据索引

| 证据 | 位置 |
| --- | --- |
| 自动化结果摘要 | `docs/evidence/iter-1/last-run.json` |
| 空库界面（E2E） | `docs/evidence/iter-1/01-library-empty.png` |
| 示例加载后教程库 | `docs/evidence/iter-1/02-library-samples.png` |
| 编辑器只读预览 | `docs/evidence/iter-1/03-editor-preview.png` |
| 快捷键设置页 | `docs/evidence/iter-1/04-settings-hotkeys.png` |
| 录制后生成的草稿教程 | `docs/evidence/iter-1/05-recording-editor.png` |
| 已打包冒烟结果（终端输出） | 本轮工作日志（未随源码提交）；复现命令见 `README.md` 与 `_work/packaged-smoke2.mjs` |
| 构建产物 | `release/WindowRecipe-1.0.0-x64-setup.exe`、`release/win-unpacked/` |
| 方案文档 | `..\WindowRecipe 开发方案与实施计划 V1.0.pdf`（仓库上一级目录） |
| Git 仓库与迭代一标签 | `windowrecipe/.git`（分支 `main`；首次提交 `b555b8e`，标签 `iter-1-recording`，`git log` 查看完整记录） |

> 首轮收口日期：2026-12-17 15:00。收尾补测见 §9。若后续补做全新测试账户/VM 或 5 分钟人工口述彩排（公开远端子项已于 17:46 补齐，见 §9.7），请继续在本文件追加记录，不要改写历史事实为“已通过”。

## 9. 收尾补测记录（2026-12-17 15:20–16:10）

> 本节记录 §4–§7 之后的补测与收尾，与 `docs/test-report.md` 第 10 节互相对应；原始首轮记录保留在 §4–§7，不被静默改写。

### 9.1 性能基准与截图链路优化

- **测什么**：点击到 PNG 文件落盘的端到端延迟（鼠标按下事件 → 窗口级 300 ms 收口 → 合并判定 → 截屏 → 写文件 → 步骤入库完成），以及 2000 次键盘、左键钩子回调内耗时。目标：点击→落盘 P95 ≤ 500 ms；2000 次回调 P99 ≤ 20 ms。
- **怎么测**：新增 `src/main/recording/perf.ts`（仅在 `WR_PERF_LOG` 开启时记录钩子进入/处理结束时间、样本与标记，退出时原子写文件；生产默认关闭）、`tests/perf/InputInjector.cs`（编译为 `tests/perf-artifacts/InputInjector.exe`，向隔离靶机窗口注入真实系统级焦点/点击/按键/热键）和 `tests/perf/run-perf.mjs`（`npm run perf`；启动开发构建 + 隔离数据目录 + 隔离靶机，采集后自动清理）。指标口径、环境、原始样本均在 `tests/perf-artifacts/` 与 `docs/evidence/iter-1/perf/`。
- **旧路径结果**：`desktopCapturer` 截屏 + 300 ms 收口 → P95 **875.67 ms**（P50 867.62 ms，n=40），不达标；钩子回调 P99 键盘 0.03 ms / 左键 0.28 ms，达标。Electron 微基准显示 `desktopCapturer.getSources` 约 380–434 ms、缩略图 PNG 编码约 170 ms，GDI 原型截屏 + PNG 保存合计约 87–100 ms。
- **优化**：在 `resources/UiaHelper.cs` 增加 `capture` 命令，用 GDI `CopyFromScreen` 截屏并保存 PNG（写到 `.tmp` 后原子改名，优先写入调用方指定路径）；`UiaClient` 增加 `capture`（长超时、独立请求队列）；`SystemAdapter` 增加可选 `captureToFile`（占位缓冲返回 `null`）；`WindowsAdapter` 优先走原生截屏，失败返回 `null` 由控制器回退原 `desktopCapturer` 缓冲；`scripts/build-uia-helper.ps1` 增加 `System.Drawing.dll` 引用并重建 `resources/UiaHelper.exe`。原截图 6 s 超时与 1 次重试策略不变，合并规则不变。
- **新结果**：点击→落盘 P95 **414.03 ms**（n=40，2 次预热不计；P50 409.32 ms、均值 409.25 ms、P99 418.63 ms、min 395.53 ms、max 421.38 ms），**达标**；键盘回调内 P99 **0.03 ms**（n=2000），左键回调内 P99 **0.28 ms**（n=42），**达标**；点击标记到钩子回调送达 P99 约 2.59 ms，按键约 1 ms。数据来自同一台开发机（Windows 11 NT 10.0.26300 x64、i9-14900HX、约 16 GB、32 逻辑核、单屏 2560×1600 @150%、Electron 43.10.0、Node 24.22.1）。
- **口径与限制**：应用以开发构建运行（`isPackaged:false`，由 Playwright 启动）；输入是系统级合成注入（`SendInput`/`keybd_event`）到自建测试窗口，不是物理鼠标；计时结束点是 PNG 已写入磁盘、步骤入库完成，不是画面可见；只测单屏 150% 缩放与单次 2 分钟内的采样，不代表多显示器、低配机器、长时录制或安装版构建的性能。
- **回归**：`tests/unit/recording.test.ts` 由 18 项增至 **20 项**（原生截屏路径与失败回退），全部 **46 项通过**；`npm run verify` 通过（typecheck、lint、46 项单测、生产构建、UIA 编译）；`npm run test:e2e` 重新执行 **37 项断言通过**。
- **方案文档同步**：`D:\个人作品\WindowRecipe 开发方案与实施计划 V1.0.docx/.pdf` 已按 6 s 超时 + 1 次重试同步相关章节并重新导出（132 页）。

### 9.2 自动化现场彩排（无人声口述）

- 脚本 `tests/rehearsal/m1.mjs`（`npm run test:rehearsal`）：启动独立 `WR_USER_DATA_DIR` 的 `release/win-unpacked/WindowRecipe.exe`（或 `WR_REHEARSAL_EXE` 指定的安装版）与隔离靶机窗口，使用真实合成全局热键与系统键鼠输入，走完：空库 → 加载示例 → 热键开始（主窗隐藏、HUD 显示）→ 同区域 3 连点合并为 1 步 → 点击输入框并键入 `hello world`（ASCII 兜底，输入段附着到点击步骤）→ 暂停期间点击被忽略 → 继续 → 补一步 → 热键停止后自动进入编辑器（3 步均有真实截图）→ 返回教程库等 2 s 不被自动拉回 → 回收站移入/恢复/再次移入/输入“彻底删除”确认后彻底清除。
- **结果**：**38/38 断言通过**，总用时 **29,789 ms**；热键开始/暂停/继续/停止响应 50 / 18 / 39 / 41 ms；录制中内存均值 **588.4 MB**（峰值 611.8 MB）、CPU 均值折算整机 **0.3%**；空闲内存 683.8 MB。证据：`docs/evidence/iter-1/rehearsal/`（`rehearsal-result.json` + 00–09 截图）。
- 脚本自身两处修正：结果读取由 `tutorial.steps` 改为 `tutorials.get(...).value` 的 `{ tutorial, steps }`（应用 API 未改）；`collectMetrics` 的 PowerShell 路径由错误双反斜杠修正为正确转义。它们分别修复了彩排断言脚本与指标采集脚本，不涉及应用缺陷。
- 已知非阻断小问题：生成的点击步骤纯文本说明仍是通用“点击「目标」区域”，输入文字只进入步骤标题；不影响回放与验收，留待迭代二 AI/模板文案优化。

### 9.3 干净应用状态下的安装验收（本机）

- **前置**：开发期 `%APPDATA%\windowrecipe` 完整备份并移出到 `windowrecipe/_work/userdata-dev-backup-20261217/`（56 个文件，11,602,977 字节），使安装版从“无教程、无设置的首次启动状态”开始；随后静默运行 `release/WindowRecipe-1.0.0-x64-setup.exe /S`：退出码 0，安装到 `C:\Users\王骐\AppData\Local\Programs\WindowRecipe`（每用户安装），主程序版本 1.0.0.0，HKCU 卸载项 `WindowRecipe 1.0.0`，桌面与开始菜单快捷方式已创建，安装版 `resources/UiaHelper.exe` 与仓库构建产物 SHA-256 一致。
- **安装版彩排**：`WR_REHEARSAL_EXE=<安装目录>\WindowRecipe.exe`，`WR_REHEARSAL_USE_DEFAULT_DATA=1`（不设 `WR_USER_DATA_DIR`，使用默认 `%APPDATA%\windowrecipe`）执行同一彩排：**38/38 断言通过**，总用时 **28,516 ms**；热键响应 48 / 27 / 22 / 55 ms；录制中内存均值 **583.4 MB**、CPU 约 **0.3%** 整机、空闲 702.7 MB。`rehearsal-result.json` 记录 `app` 指向安装目录、`pageUrl` 指向安装目录内 `resources/app.asar/out/renderer/index.html`、`dataDirMode=app-default`；结束后默认数据目录按脚本清理（再次启动仍为首次启动状态）。证据：`docs/evidence/iter-1/clean-install/`（`rehearsal-result.json` + 00–09 截图）。
- **当前安装包**：`release/WindowRecipe-1.0.0-x64-setup.exe`，126,673,990 字节，生成于 2026-12-17 15:44:21，SHA-256 `C74681D75D5C5DB501D2CED5760A07A43F48C5E67804DA62D7AA75BC912ADFE5`。
- **边界**：这是本机上“干净应用状态 + 安装版 + 默认数据目录 + 不依赖源码目录”的验收，**不是**全新 Windows 测试账户、Windows Sandbox 或第二台机器验收。本机为 Windows 11 家庭版、当前用户非管理员，Windows Sandbox 不可用；静默安装没有弹窗，未人工目视确认 SmartScreen 提示文案。
- 应用目前保持安装状态以便直接双击体验；若需恢复开发期数据，将 `_work/userdata-dev-backup-20261217` 复制回 `%APPDATA%\windowrecipe` 即可。

### 9.4 5 分钟人工彩排

- 执行单与口播稿：`docs/evidence/iter-1/rehearsal/5min-rehearsal-script.md`（0:00–5:00 十段动作/预期/口播稿、前检查、彩排后本人签名记录表），把 9.2/9.3 的主链路放进 5 分钟节奏并补齐讲解、边界与工程状态说明。
- **状态：待作者本人执行。** AI 与合成输入不能替代本人出镜口述、现场判断和签字；请按执行单完整走一遍并填写记录表。完成前，对外只能表述为“自动化彩排与安装版验收通过，人工口述彩排待本人完成”。

### 9.5 遗留事项与迭代一出口结论

1. ~~公开 Git 远端~~ **已完成（2026-12-17 17:46）**：用户授权上传后，在已登录 GitHub 的 Edge 会话中创建公开仓库 <https://github.com/atop49/windowrecipe>，本地 `main` 与附注标签 `iter-1-recording` 已推送；详见 §9.7。
2. **人工 5 分钟口述彩排**：见 §9.4，待作者本人完成。
3. **全新 Windows 测试账户 / 虚拟机 / 第二台机器验收**：未做；本机 Windows Sandbox 不可用。当前证据只支撑“本机干净应用状态 + 安装版验收通过”。
4. **未验证项**：长时录制稳定性（>2 分钟/久录浸泡）、多显示器与不同缩放组合、真实密码框遮挡输入、快捷键冲突提示 UI 端到端、崩溃/断电恢复、现代记事本 TextPattern 路径复验、静默安装 SmartScreen 可视化提示文案。
5. **迭代一出口结论**：M1“录制可回放”主链路已可演示、可回放、可复现，公开源码仓库与迭代一标签已推送；性能目标在开发机单屏 150% 条件下达标；本机干净应用状态安装版彩排通过。课程最终验收仍缺人工口述彩排、全新环境验收与迭代二/三交付物（`docs/test-report.md` §10 同口径）。

### 9.6 新增证据索引

| 证据 | 位置 |
| --- | --- |
| 性能基准原始结果与时间线 | `tests/perf-artifacts/`（`perf-result.json`、`perf-samples.json`、`clicks-timeline.txt`、`keys-timeline.txt`）；副本在 `docs/evidence/iter-1/perf/` |
| 现场彩排结果与截图 | `docs/evidence/iter-1/rehearsal/`（`rehearsal-result.json`、00–09 截图） |
| 5 分钟人工彩排执行单 | `docs/evidence/iter-1/rehearsal/5min-rehearsal-script.md`（待本人执行并填表） |
| 安装版干净数据目录彩排证据 | `docs/evidence/iter-1/clean-install/`（`rehearsal-result.json`、00–09 截图） |
| 更新后的测试报告 | `docs/test-report.md`（§6 性能、§7 遗留、§10 收尾补测记录） |
| 回归结果 | `tests/e2e-artifacts/last-run.json`（37 项断言）；`docs/evidence/iter-1/last-run.json` 的首轮快照仍保留 |

### 9.7 Git 收尾

- 分支 `main`；迭代一首次功能提交为 `b555b8e`，首轮文档补记为 `34b4ba0`，收尾提交为 `f185cc8`（性能优化、彩排/安装验收脚本、测试报告与记录、证据文件）；附注标签 `iter-1-recording` 指向 `f185cc8`。
- **公开远端**（2026-12-17 17:46，经用户授权）：<https://github.com/atop49/windowrecipe>（Public，默认分支 `main`）。`origin` 为 `git@github.com:atop49/windowrecipe.git`；因本机访问 22 端口被拒，仓库级 `url.ssh://git@ssh.github.com:443/.insteadOf=git@github.com:` 经 SSH 443 推送。`git push -u origin main --tags` 成功；`git ls-remote origin` 验证 `refs/heads/main` 为 `f185cc8`，`refs/tags/iter-1-recording` 附注标签对象 `cff7fe8` 解引用到 `f185cc8`（GitHub API 同值）。
- 公开仓库建立后新增的文档补记（记录仓库地址、推送状态与本文件 §9.5/§9.7 的更新）以普通 docs 提交追加在 `f185cc8` 之后并推送 `main`；不移动标签，标签仍标记代码/验证收尾提交 `f185cc8`。安装包 `release/WindowRecipe-1.0.0-x64-setup.exe` 约 126.6 MB，被 `.gitignore` 排除，未作为 Release 附件上传。
- 未重写既有提交历史。本地 Git 位于 `C:\Users\王骐\AppData\Local\Programs\Git\cmd\git.exe`（未加入系统 PATH）；源码仓库不含 `node_modules/`、`out/`、`release/`（安装包单独提交/归档）。
