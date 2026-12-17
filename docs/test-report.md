# WindowRecipe 测试报告（迭代一、迭代二）

> 阅读说明：§1–§10 是 2026-12-17 下午迭代一收尾时的事实记录，保持原文不回改；**迭代二（编辑器、标注、AI 初稿、状态机）的验证结果与边界见 §11**。两轮范围与结论分开表述，当前完成度以 §11 与 `README.md`、`docs/iterations/iter-2.md` 为准。

- 项目：WindowRecipe 桌面操作捕获与 AI 图文教程制作工具
- 测试日期：2026-12-17
- 被测版本：1.0.0（迭代一）
- 环境：Windows 11 x64 开发机；系统显示缩放 150%；Node 24.22.1；Electron 43.10.0；Microsoft Word（仅用于方案文档导出，不参与应用测试）
- 结论摘要：**自动化验证通过（单测 46 项、E2E 37 项断言、现场彩排 38/38 断言）；安装包构建/安装/卸载与打包副本冒烟通过；性能基准达标（点击→落盘 P95 414.03 ms、钩子回调 P99 ≤ 0.28 ms）；已安装副本在默认用户数据目录、全新应用状态下复跑彩排 38/38；公开 GitHub 仓库 [atop49/windowrecipe](https://github.com/atop49/windowrecipe) 已建立（`main` 分支、附注标签 `iter-1-recording`），完整历史含迭代一功能、文档与收尾提交。尚未完成的是需要本人或外部条件的项：5 分钟人工口述彩排（执行单与口播稿已备）、干净 Windows 账户/虚拟机或第二台机器复验，以及迭代二/三后续历史；不能视为最终验收。**

## 1. 最终验证任务

| 步骤 | 命令 | 结果 | 日志 |
| --- | --- | --- | --- |
| 类型检查 + ESLint + 单元测试 + electron-vite 构建 + UIA 助手编译 | `npm run verify` | **通过，退出码 0** | `_work/verify-final.log`（工作文件） |
| NSIS 安装包构建（含再次构建与 UIA 编译） | `npm run package` | **通过，退出码 0** | `_work/package-final.log`（工作文件） |
| 单元测试 | `npm test` | 3 个测试文件、44 项通过 | 见 `verify-final.log` |
| E2E | `npm run test:e2e` | 37 项断言通过 | `docs/evidence/iter-1/last-run.json`、`tests/e2e-artifacts/` |
| Lint | `npm run lint` | 0 错误、0 警告 | 直接输出 |

> 完整终端输出中的中文可能因 PowerShell 控制台编码显示为乱码；成功/失败以退出码与产物为准。

## 2. 单元测试覆盖（44 项）

| 测试文件 | 数量 | 覆盖要点 |
| --- | --- | --- |
| `tests/unit/shared.test.ts` | 19 | 富文本 zod schema 与纯文本投影、标注 schema、坐标映射、点击合并（窗口/距离/时间/按键）、输入摘要上限与 ASCII 兜底条件、密码框遮挡计算、模板生成、预检规则编号与错误码注册表、IPC 输入校验 |
| `tests/unit/db.test.ts` | 7 | 迁移版本与 7 张表、默认设置、示例加载与幂等（未修改不重复、已修改复制副本）、教程软删除/恢复/彻底删除、步骤状态流转与归档、事务回滚、导出记录、会话关闭与占位替换 |
| `tests/unit/recording.test.ts` | 18 | 五态录制控制器、快捷键状态机、点击触发截图、同窗合并/补最终截图、窗口切换步骤、输入段聚合与附着、密码框不保存字符、截图失败占位与稍后替换、截图超时后重试一次再占位、缓冲溢出有界、停止后收尾与未决任务处理、手动补步、关闭时同步写入 |

统计以 Vitest 实际输出为准；后期仅做了等价重构（`let→const`、无行为变化的清空替换）并重新通过 `npm run verify`。

## 3. E2E 测试（37 项断言）

脚本：`tests/e2e/run-e2e.mjs`；隔离临时 `userData` 目录；启动独立测试输入窗口 `tests/e2e/fixtures/input-target`；不接触用户已有的其他应用窗口。

覆盖流程：
1. 空库界面与空状态；
2. 加载内置示例（2 本、步数、摘要、缩略图）；
3. 进入教程预览/编辑器，检查 8 个步骤、只读预览与截图文件可读；
4. 修改教程标题并保存；
5. 快捷键设置页三个热键注册状态；
6. 重命名 → 移入回收站 → 恢复 → 再次移入回收站 → 输入确认词彻底删除；
7. 通过应用 API 开始录制 → 主窗口隐藏、悬浮条出现 → 合成点击与键入 `hello world` → 停止 → 自动进入录制草稿，草稿含输入摘要与真实截图；
8. 录制结束后应用仍在运行并可导航。

结果文件：`docs/evidence/iter-1/last-run.json`（`status: "passed"`, `passed: 37`）。截图证据：同目录 5 张 PNG。

**局限**：这是 Playwright + Electron + 系统合成输入驱动的集成测试，不是人工物理操作验收；合成输入使用 `mouse_event` / `SendKeys` / `keybd_event`。测试窗口的点击触发录制 API 而非真实物理鼠标，但生成输入段与截图走的是真实系统钩子与 `desktopCapturer` 路径。

## 4. 打包产物验证

| 项目 | 方式 | 结果 |
| --- | --- | --- |
| 免安装目录 | `npm run package:dir` → `release/win-unpacked/WindowRecipe.exe` | 成功；资源含 `UiaHelper.exe`、示例、图标、原生模块 |
| 打包副本冒烟 | `--remote-debugging-port=9555` + Playwright `chromium.connectOverCDP` + 独立 `WR_USER_DATA_DIR` | 通过：`isPackaged === true`；2 个页面（主窗、悬浮条）；示例加载成功（2 本、5 步、首步含截图） |
| NSIS 安装包 | `npm run package` → `release/WindowRecipe-1.0.0-x64-setup.exe` | 生成成功（约 126.6 MB，另有 `.blockmap`）；未签名 |
| 静默安装 | `setup.exe /S /D=<临时目录>` | 退出码 0 |
| 已安装副本冒烟 | 启动已安装 `WindowRecipe.exe --remote-debugging-port=9566` 后执行同一 CDP 冒烟 | 通过（`PACKAGED SMOKE PASSED`） |
| 卸载 | `Uninstall WindowRecipe.exe /S` | 退出码 0；安装目录已移除 |

注：Playwright `_electron.launch({ executablePath })` 直接启动打包 exe 在本机不稳定（主进程出现但无 renderer），改走 CDP 远程调试端口验证。此方式需要在启动时附带 `--remote-debugging-port`，正常双击启动不启用。未签名的安装包首次运行可能触发 SmartScreen 提示。**验证是在开发机上完成，不是干净虚拟机/第二台机器。** 收尾补测（见第 10 节）另做了“干净应用状态”的安装版验收：备份并移除 `%APPDATA%\windowrecipe` 后重新静默安装，在默认用户数据目录下用全新首次启动状态复跑彩排 38/38；它仍不是全新 Windows 用户或虚拟机。

## 5. 手工 / 半自动走查记录

| 项目 | 结果 |
| --- | --- |
| 开发实例通过 CDP 操作（加载示例、打开编辑器、改名、回收站、设置页） | 通过；截图见工作目录 `_work/shot-*.png` |
| 全局热键开始/停止（`keybd_event` 合成） | 通过；主窗隐藏、悬浮条出现、自动打开草稿 |
| 真实系统输入（自建 Electron 测试窗口、`hello world`） | 通过；生成点击+输入合并步骤与截图；测试教程已清理 |
| 悬浮条“+ 补一步” | 通过；生成手动步骤并附截图 |
| 现场彩排（真实合成热键 + 真实鼠标/键盘 + 隔离靶机，`tests/rehearsal/m1.mjs`） | 通过：38/38 断言，总用时约 29.7 s；结果与截图在 `docs/evidence/iter-1/rehearsal/`。不含口述，不能替代 5 分钟本人彩排 |
| 已安装副本 + 默认用户数据目录的干净应用状态彩排 | 通过：38/38 断言，约 28.5 s；结果与截图在 `docs/evidence/iter-1/clean-install/` |
| Windows 记事本 UIA 输入读取（早期） | **未通过**：现代记事本未暴露可编辑控件值，输入摘要为空；随后增加 TextPattern 读取、源码回退并重编译，**未在该场景复验成功** |
| 密码框自动遮挡（真实界面） | **未验证**（仅规则单测） |
| 暂停/继续 | 彩排 38/38 中经合成热键走通（暂停期间真实点击被忽略，继续后可正常捕获） |
| 快捷键冲突提示 UI、热键失效恢复 | 仅单测；**未完成**完整人工端到端走查 |
| 多显示器 / 不同缩放 | **未验证**（仅单屏 150% 间接覆盖） |
| 崩溃/断电恢复、占位图人工替换 | 规则单测通过；**未演练** |

## 6. 性能测试（收尾补测，2026-12-17）

**结论：两项核心指标达标。数据只代表本开发机与迭代一功能范围，不是任意机器/负载下的保证值。**

| 指标 | 目标 | 实测 | 口径 | 结论 |
| --- | --- | --- | --- | --- |
| 点击 → 截图落盘 | P95 ≤ 500 ms | **P95 414.03 ms**；P50 409.32 ms；均值 409.25 ms；最小 395.53 ms；最大 421.38 ms；n=40 | 真实系统左键注入时刻（UTC 纪元毫秒）→ 该步骤 PNG 文件 mtime；间隔 900 ms 避免被合并；前 2 次预热单列（420.25 / 409.91 ms），不计入 P95 | 通过 |
| 钩子回调内耗时 | P99 ≤ 20 ms | 键盘 **P99 0.03 ms**（n=2000）；左键 P99 0.28 ms（n=42） | 适配器回调内 `performance.now()` 计时；仅在 `WR_PERF_LOG` 开启时采样，生产默认路径不装计时 | 通过 |
| 钩子送达延迟（参考） | — | 键盘 P99 1 ms；左键 P99 2.59 ms | 注入线程时间戳 → 回调时间戳；本机同进程时钟，分辨率约 1 ms | 参考 |
| 录制中整机 CPU | 迭代一未设硬上限 | 原始均值 11% ÷ 32 逻辑核 ≈ **0.3% 整机**（3 次采样） | `Win32_PerfFormattedData` 的 `WindowRecipe*` 原始百分比 ÷ 逻辑核数；现场彩排（win-unpacked） | 记录 |
| 录制中内存 | 迭代一未设硬上限 | 均值 **588.4 MB**（win-unpacked 彩排）；**583.4 MB**（安装版干净彩排） | 按可执行文件路径前缀汇总的 `WorkingSetSize`，3 次采样；空闲时约 0.68–0.70 GB，未做长时浸泡 | 记录 |
| 热键响应（合成键按下 → 状态变更） | 参考 | win-unpacked：开始 50 / 暂停 18 / 继续 39 / 停止 41 ms；安装版：48 / 27 / 22 / 55 ms | `keybd_event` 发出时刻到 CDP 轮询看到状态变更的上界，含轮询间隔，非驱动级精度 | 记录 |

**方法**：`npm run perf`（`tests/perf/run-perf.mjs` + `InputInjector.cs`，基于真实 electron-vite 构建 + 隔离靶机 + 真实系统输入）执行基准；原始结果与样本在 `docs/evidence/iter-1/perf/`（`perf-result.json`、`clicks-timeline.txt`、`keys-timeline.txt`、`perf-samples.json`），脚本在 `tests/perf/`。环境：Windows 11（NT 10.0.26300，x64）、Intel Core i9-14900HX、约 16 GB 内存、32 逻辑核、单屏 2560×1600 @150%、Electron 43.10.0、Node 24.22.1、应用版本 1.0.0（开发构建，`isPackaged: false`）。

**优化过程（决策记录）**：

1. 初版截图用 Electron `desktopCapturer.getSources`（2561×1601 原始分辨率，`thumbnailSize` 4096）：同一脚本测得点击→落盘 **P95 875.67 ms**、P50 867.62 ms，不达标；`_work/measure-capture.js` 分段微基准显示 `getSources` 约 380–434 ms、`thumbnail.toPNG()` 约 170 ms、写盘约 1 ms，单是管线本身已约 556 ms，叠加 300 ms 稳定等待后无法满足 500 ms。
2. 改为在既有 C# `UiaHelper` 中新增 `capture` 命令：GDI `CopyFromScreen` 截取物理像素 → `Bitmap.Save` 编码 PNG 写入 `.tmp` 后原子改名，返回真实尺寸；主进程 `UiaClient` 通过同一个命名管道串行调用，`WindowsAdapter` 在原生路径可用时优先使用，`controller.takeScreenshot` 保留原 `capture` 缓冲路径作为测试/回退。`_work/CaptureBench.cs` 微基准：整屏取像约 26–40 ms、PNG 编码约 60 ms，合计约 87–100 ms。
3. 完整性保护未变：保留 300 ms 稳定等待、单次 6 s 超时、失败重试 1 次（间隔 200 ms）、仍失败则占位并继续；截图仍不包含悬浮条/主窗（主窗隐藏、悬浮条 `setContentProtection(true)`）。
4. 结果：P95 从 875.67 ms 降到 **414.03 ms**（约 −52.7%），达标；P99 为 418.63 ms。UiaHelper 协议、`captureToFile` 接口与测试在 `src/main/recording/`、`tests/unit/recording.test.ts`（单测由 44 项增至 46 项），助手重建需 `npm run build:uia`。

**限制**：仅 40 个计入点击样本、一次短录制（约 42 步）与 3 次资源采样；未覆盖多显示器/不同缩放、长时间录制、内存泄漏浸泡、低端机；录制中 Electron 多进程内存约 0.58–0.70 GB，仅如实记录；性能脚本以 `build` 后的应用为对象（非安装版可执行文件），原生截图路径与安装版相同。

## 7. 未测与遗留缺陷清单

1. 公开 GitHub 仓库 <https://github.com/atop49/windowrecipe> 与附注标签 `iter-1-recording`（指向收尾提交 `f185cc8`）已建立并推送；本地仓库（`C:\Users\王骐\AppData\Local\Programs\Git\cmd\git.exe`）含首次功能提交 `b555b8e`、首轮文档补记 `34b4ba0`、收尾提交 `f185cc8`。迭代二/三的提交与标签尚未建立，“至少 3 次迭代的提交历史”要求目前只能算部分满足。
2. 现代记事本 / WinUI Document 输入读取未复验；建议加测试用例并实测。
3. 未在**全新 Windows 测试账户、虚拟机或第二台机器**上做安装/录制/卸载验收；本机“干净应用状态”的安装版验收已完成（见第 10 节），但不能替代前者。
4. 性能基准已完成且达标（见第 6 节）；长录制稳定性（>2 分钟/久录浸泡）、多显示器/不同缩放、真实密码框遮挡、快捷键冲突提示 UI 端到端、崩溃/断电恢复仍未完成。
5. 安装包未签名；无法自动更新。
6. 迭代一功能边界：编辑器只读预览、无标注/富文本编辑、无 AI 初稿、无导出/预检、无 M2 能力——按计划属后续迭代，但在最终作品说明文档的“完成度对照表”中必须如实标为“未开始”。
7. 5 分钟本人出镜/口述的 M1 彩排未由 AI 完成：执行单与口播稿在 `docs/evidence/iter-1/rehearsal/5min-rehearsal-script.md`，自动化现场彩排与安装版彩排各 38/38 已通过；仍需作者本人按执行单走一遍并填写记录表。

## 8. 测试事故与改进

测试早期曾误把用户已打开的记事本窗口（`run_all.bat`）当作输入靶机，向其中键入 `hello world` 并以强制结束方式清理该进程；其中用户未保存的内容可能丢失。之后全部改用自建的隔离测试窗口与独立数据目录，不再操作用户已有应用。该事故已写入迭代记录，后续桌面录制类测试应把“使用可丢弃的隔离靶机”作为硬性前置条件。

## 9. 复现方式

```powershell
cd D:\个人作品\windowrecipe
$env:ELECTRON_RUN_AS_NODE = $null
npm run verify
npm run test:e2e
npm run package
```

构建/打包前请清理或忽略 `_work/`：它是本轮开发与验证时使用的临时目录（日志、测试靶机、旧脚本），不参与源码交付。README 中列出了从安装包直接体验的步骤。

## 10. 收尾补测记录（2026-12-17 15:20–16:10）

### 10.1 性能基准与优化

- 新增 `src/main/recording/perf.ts`（仅在 `WR_PERF_LOG` 开启时记录钩子回调内耗时与样本，退出时写入文件；生产默认不启用）、`tests/perf/run-perf.mjs`、`tests/perf/InputInjector.cs`；`package.json` 增加 `npm run perf`。
- 在 `resources/UiaHelper.cs` 增加 `capture` 命令（GDI 截屏 + PNG 编码原子落盘），`UiaClient`、`SystemAdapter.captureToFile`、`WindowsAdapter`、`controller.takeScreenshot` 接入并保留原 `desktopCapturer` 缓冲回退；`scripts/build-uia-helper.ps1` 增加 `System.Drawing.dll` 引用并重建助手。
- 开发机结果：点击→落盘 P95 **414.03 ms**（n=40，2 次预热不计；P50 409.32 ms、P99 418.63 ms），旧 desktopCapturer 路径 P95 875.67 ms；键盘/左键回调内耗时 P99 分别为 0.03 / 0.28 ms（目标 ≤20 ms）。原始数据在 `tests/perf-artifacts/` 与 `docs/evidence/iter-1/perf/`。数据口径、优化过程与限制见第 6 节。
- 单测更新：`tests/unit/recording.test.ts` 增加原生截图路径/失败回退用例，共 **46 项通过**；`npm run verify` 通过（typecheck、lint、46 项单测、构建与 UIA 编译）。
- 重新执行 `npm run test:e2e`：**37 项断言通过**；重新打包成功（setup 126.6 MB，2026-12-17 15:44:21 生成；当前 SHA-256 `C74681D75D5C5DB501D2CED5760A07A43F48C5E67804DA62D7AA75BC912ADFE5`）。

### 10.2 现场彩排（自动化操作，无口述）

- 新增 `tests/rehearsal/m1.mjs`（`npm run test:rehearsal`）：拉起 `release/win-unpacked/WindowRecipe.exe`（独立 `WR_USER_DATA_DIR`）、隔离输入靶机，用真实合成全局热键与系统键鼠输入走完：空库→加载示例→热键开始（主窗隐藏、HUD 显示）→同区域 3 连点合并为 1 步→点击输入 `hello world`（输入段 ASCII 兜底并附着到点击步骤）→暂停期间点击被忽略→继续→补一步→热键停止后自动进入编辑器（3 步均有真实截图）→返回教程库等待 2 秒不被自动拉回→回收站移入/恢复/再次移入/输入“彻底删除”后彻底清除。
- 结果：**38/38 断言通过**，总用时 29,789 ms；热键响应 50 / 18 / 39 / 41 ms；录制中内存均值 588.4 MB、CPU 折算整机 0.3%；空闲 683.8 MB。证据：`docs/evidence/iter-1/rehearsal/`（`rehearsal-result.json` 与 `00`–`09` 截图）。已知小问题（不阻断）：生成的步骤纯文本仍为“点击「目标」区域”，输入文字只进入标题，留待迭代二编辑器/AI 文案阶段优化。

### 10.3 干净应用状态下的安装验收

- 先备份并将开发期 `%APPDATA%\windowrecipe` 移出（备份位于 `_work/userdata-dev-backup-20261217/`，56 个文件、11,602,977 字节），使应用回到无任何教程/设置的全新首次启动状态。
- 以当前用户静默运行 `release/WindowRecipe-1.0.0-x64-setup.exe /S`：退出码 0；按用户安装到 `C:\Users\王骐\AppData\Local\Programs\WindowRecipe`（per-user，HKCU 卸载项 `WindowRecipe 1.0.0`）；主程序版本 `1.0.0.0`；`resources/UiaHelper.exe` 与仓库构建产物 SHA-256 一致；桌面与开始菜单快捷方式已创建。
- 以安装版 `WindowRecipe.exe` 启动，**不设置 `WR_USER_DATA_DIR`**，使用默认 `%APPDATA%\windowrecipe`（结果中 `dataDirMode=app-default`，页面 URL 指向安装目录内 `resources/app.asar`），执行同一彩排：**38/38 断言通过**，总用时 28,516 ms；热键 48 / 27 / 22 / 55 ms；录制中内存均值 583.4 MB、CPU 约 0.3% 整机、空闲 702.7 MB。证据：`docs/evidence/iter-1/clean-install/`。
- 彩排结束后脚本清除了该默认数据目录（再次启动仍为首次启动状态）。应用目前保持安装状态，方便直接双击体验；如需还原开发数据，可将上述备份复制回 `%APPDATA%\windowrecipe`。
- **边界**：这是本机上“卸载干净/首次启动状态 + 安装版 + 默认数据目录 + 不依赖源码目录”的验收，不是全新 Windows 用户、Windows Sandbox 或第二台机器验收（本机为 Windows 11 家庭版、当前用户非管理员，无法启用 Windows Sandbox）；静默安装没有弹窗，未人工目视确认 SmartScreen 提示文案。

### 10.4 5 分钟人工彩排

- 已准备 `docs/evidence/iter-1/rehearsal/5min-rehearsal-script.md`：含前检查、0:00–5:00 十段动作/预期/口播稿、彩排后本人签名记录表；它把上述 38/38 主链路放进 5 分钟节奏并补齐讲解与边界说明。
- **状态：待作者本人完成**。AI 不能替代本人出镜口述与签字确认；完成并填写记录表后，才可将此项记为“人工彩排完成”。在此之前，迭代一可视为“功能与自动化验证通过、人工口述彩排待本人执行”。

## 11. 迭代二验证记录（2026-12-17 18:00–18:45）

> 迭代二范围：Tiptap 富文本、批注、Konva 图片标注、步骤排序/合并/拆分/换图、状态机与确认门禁、历史版本/回滚、AI 设置与加密 Key、AI 初稿流水线/封面/重新生成/回退/取消/人工内容保护、运行记录。**导出前预检与 PDF/HTML/Markdown 导出调整至迭代三，本轮未实现、未测试。**

### 11.1 自动化结果

| 项目 | 结果 | 证据 |
| --- | --- | --- |
| 格式 / 静态检查 | `npm run format`（已格式化）、`npm run lint`、`npm run typecheck` 全部通过 | 终端输出 |
| 单元测试 | **74 项通过 / 5 个文件**：shared 19、iteration2 规则 17、aiClient 11、db 7、recording 20 | `npm test` |
| 生产构建与 verify | `npm run verify` 通过（含 UIA 助手重建） | 终端输出 |
| 主 E2E | **42 项断言通过**，无未捕获页面错误 | `tests/e2e-artifacts/last-run.json` 与截图（已忽略，不入库） |
| AI E2E（开发版） | **25 项断言通过** | `tests/e2e-artifacts/ai-last-run.json` |
| AI E2E（打包版 `win-unpacked`） | **25 项断言通过**，通过 `WR_E2E_EXE` 指向打包版 exe、`WR_E2E_OUT=docs/evidence/iter-2/packaged-ai` 输出证据 | `docs/evidence/iter-2/packaged-ai/`（5 张 PNG + `ai-last-run.json`） |
| 打包 | `npm run package` 成功；`release/WindowRecipe-1.0.0-x64-setup.exe` 128,642,811 字节，SHA-256 `94D82DA9C96BBAFA3AA37174376317B212A2BDE8045FAEFC04A0C7BF3E5C8269`，2026-12-17 18:40:16 | `_work/package-iter2.log` |
| 打包版彩排（备用热键） | **42/42 断言通过**，34,554 ms；热键 60/17/21/38 ms；内存均值 600.9 MB、CPU 约 0.9% 整机、空闲 751.3 MB | `docs/evidence/iter-2/rehearsal/`（`rehearsal-result.json` + 00–09 PNG） |

### 11.2 AI E2E 三段覆盖（开发版与打包版结果一致）

- **A 失败回退与手工重试**：mock 返回 HTTP 500 → 编辑器在 AI 完成前已打开并存在本地模板草稿；失败后步骤保留模板标题/描述、`ai_state=fallback`、封面保持模板、不生成 AI 封面；`ai_runs` 记 `draft/failed/AI_SERVER`；手工点“生成 AI 初稿”重试成功 → 步骤 `workflow_state=ai_draft`、`ai_state=applied`、`text_source=ai`、`revision+1`；教程标题与简介变为 AI 来源；运行记录同时保留失败与成功历史。
- **B 运行中人工编辑保护**：mock 延迟期间通过 UI 修改教程标题与步骤标题并保存完成（AI 仍在运行）；返回后人工改过的步骤保留人工标题/正文与 `edited`，未被 AI 静默覆盖；未人工编辑步骤正常由 AI 写入；人工改过的教程标题保留，未修改的教程简介由 AI 写入；`ai_runs` 统计请求 2 步、成功 1 步、跳过 1 步。
- **C 取消任务**：AI 运行中点击“取消任务” → 步骤保留本地模板原文、不残留 `generating`；`ai_runs` 状态 `cancelled`；不生成 AI 封面；页面无未捕获错误（0）。

### 11.3 半自动 UI 走查（开发版 CDP + mock AI）

- **富文本**：加粗、颜色（`#1D4ED8`）、高亮（`#FEF08A`）、批注写入 ProseMirror JSON，批注条目与 `comment` mark 的 `commentId` 对应，重开教程后仍在；**标注**：矩形、马赛克（不透明块）、箭头与文字创建/移动/缩放/锁定/删除通过，坐标以原图像素保存（150% DPI）；**状态**：修改敏感自查→无敏感信息→确认后 `confirmed` 且 revision 不变；再改文字回退 `edited`、revision+1、确认时间清空；**结构操作**：拆分得到“（续）”步骤（无截图）、合并保留首步并吸收后步、上移/下移、删除与撤销、替换截图后重置敏感状态全部通过；**版本**：历史抽屉回滚后正文恢复、来源回退、当前版本归档 `rollback`、revision+1；**重新生成本步**：二次确认弹窗明确“替换为纯文本并归档”，成功返回 AI 初稿（`ai_draft/ai/applied/revision+1`），模拟 HTTP 500 时原文不变、提示“AI 暂不可用，当前版本未改动”，`ai_runs` 记失败。脚本位于 `_work/ui-test2*.mjs`（未入库）。
- 走查中发现的偏差均为**测试断言问题**（例如 `AiRunRecord` 不含 `phase` 字段、PowerShell 热键被已安装实例占用、`Split` 未移动光标导致位置为文末），修正测试方式后通过；未发现阻断功能缺陷。期间把窗口热键失败原因定位为已安装实例 PID 6032 占用默认三组热键；未结束该进程，改用 API 启动录制（功能测试）与备用热键（彩排）。

### 11.4 边界与未验证项（不得略过）

1. **真实外部 AI 服务未验收**（DeepSeek 等）：自动化使用本地 mock，验证协议/超时/重试/错误分支和人工保护，不代表真实供应商的兼容性、配额与限流。
2. **导出、预检、烘焙未实现**；PDF/HTML/Markdown 未测试。属于迭代三。
3. 迭代二未重跑安装版干净默认数据目录验收；已安装副本仍是迭代一版本。新安装包已构建，打包版 `win-unpacked` 已通过 AI E2E 25/25 与彩排 42/42（备用热键）。
4. 真实现代记事本/WinUI、真实密码框、多显示器/不同缩放、长时稳定性、崩溃/断电恢复未验收；现有性能基准（P95 414.03 ms）为迭代一数据，截图链路在迭代二未修改。
5. 示例教程的步骤都有演示用富文本/批注，批量 AI 初稿按守卫跳过它们；需要使用新录制教程体验批量 AI 改写，或使用显式“重新生成本步”。标题单独修改只置 `workflow_state=edited`，不改 `text_source`；改正文纯文本才置 `source=manual`。
6. 作者本人 5 分钟口述彩排、全新 Windows 账户/VM 验收仍未完成。

### 11.5 复现要点

- 主测试环境：`npm run build && npm run test:e2e && npm run test:e2e:ai`（AI E2E 自行启动本地 mock，随机端口与临时 `WR_USER_DATA_DIR`，不需要真实 Key）。
- 打包版 AI E2E：`$env:WR_E2E_EXE="D:\个人作品\windowrecipe\release\win-unpacked\WindowRecipe.exe"; $env:WR_E2E_OUT="D:\个人作品\windowrecipe\docs\evidence\iter-2\packaged-ai"; npm run test:e2e:ai`。
- 打包版彩排：`$env:WR_REHEARSAL_ALT_HOTKEYS="1"; $env:WR_REHEARSAL_PORT="9337"; $env:WR_REHEARSAL_EVID="docs/evidence/iter-2/rehearsal"; npm run test:rehearsal`（需先 `npm run package`；ALT 热键用于避开用户已安装实例占用的默认热键）。
- 真实用户请通过设置页配置 AI；无 Key 时全部功能仍可人工完成与确认。
