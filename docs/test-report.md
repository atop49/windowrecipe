# WindowRecipe 测试报告（迭代一至迭代六）

> 阅读说明：§1–§10 是 2026-12-17 下午迭代一收尾时的事实记录，§11 是迭代二（编辑器、标注、AI 初稿、状态机）的验证记录，均保持原文不回改；迭代三（导出前确定性预检、PDF/HTML/Markdown 导出、降级确认、烘焙、导出历史）的验证结果与边界见 §12；迭代四（录制采集增强、前后双帧、界面重构、新主题、安装版验收）的验证结果、纠正与边界见 §13；迭代五（AI 帮检查：只读审校、可选视觉图文核对、视觉模型独立配置）的结果、边界与证据见 §14；**迭代六（AI 整理建议、质量概览、安全与隐私页、视觉模型默认关闭）的结果、边界与证据见 §15**。当前完成度以 §15、`README.md` 与 `docs/iterations/iter-6-ai-organize-overview-security.md` 为准；较早轮次中“未实现 A1/A2”“检查不写 ai_runs”“旧安装包哈希”等是当时事实，迭代六实现了 A1/A2/A3 并调整了视觉授权与运行记录口径；其余未完成项（人工口述彩排、视频、全新 Windows 账户/VM、真实外部 AI 等）继续保留。

- 项目：WindowRecipe 桌面操作捕获与 AI 图文教程制作工具
- 测试日期：2026-12-17
- 被测版本：1.0.0（迭代一）
- 环境：Windows 11 x64 开发机；系统显示缩放 150%；Node 24.22.1；Electron 43.10.0；Microsoft Word（仅用于方案文档导出，不参与应用测试）
- 结论摘要：**自动化验证通过（单测 46 项、E2E 37 项断言、现场彩排 38/38 断言）；安装包构建/安装/卸载与打包副本冒烟通过；性能基准达标（点击→落盘 P95 414.03 ms、钩子回调 P99 ≤ 0.28 ms）；已安装副本在默认用户数据目录、全新应用状态下复跑彩排 38/38；公开 GitHub 仓库 [atop49/windowrecipe](https://github.com/atop49/windowrecipe) 已建立（`main` 分支、附注标签 `iter-1-recording`），完整历史含迭代一功能、文档与收尾提交。尚未完成的是需要本人或外部条件的项：5 分钟人工口述彩排（执行单与口播稿已备）、干净 Windows 账户/虚拟机或第二台机器复验，以及迭代二/三后续历史；不能视为最终验收。**
- 迭代三补充结论（2026-12-17 19:10 后）：单测 **97 项 / 7 个文件**、主 E2E **42 项**、AI E2E **25 项**、导出 E2E **38 项**（开发版与打包版）、打包版彩排 **43/43** 断言通过；PDF/HTML/Markdown 三种格式在隔离数据目录内真实导出并校验；新安装包 `release/WindowRecipe-1.0.0-x64-setup.exe`（128,663,070 字节）已生成但**未覆盖安装到本机已安装副本，也未重做干净 Windows 账户/VM 验收**；人工口述视频与最终五件套文档定稿仍未完成。详见 §12。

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

## 12. 迭代三验证记录（2026-12-17 18:45–19:20）

> 迭代三范围：导出前确定性预检、指纹与过期保护、PDF / HTML / Markdown 导出、共享渲染器标注与马赛克烘焙、Markdown 降级逐项确认、导出记录与定位、PDF 分页；不包含真实外部 AI 供应商验收、多显示器/长时压力、全新 Windows 账户/VM 验收。所有测试均在隔离临时数据目录或 `win-unpacked` 中执行，未操作用户日常数据。

### 12.1 自动化与构建结果

| 项目 | 结果 | 证据 |
| --- | --- | --- |
| 格式 / 静态检查 | 改动与新增文件经 Prettier 格式化；`npm run typecheck`、`npm run lint`、`npm run format:check`、`npm run verify` 通过 | 终端输出 |
| 单元测试 | **97 项通过 / 7 个文件**：shared 19、iteration2 规则 17、aiClient 11、db 7、recording 20、**export-rules 15**、**export-service 8** | `npm test` |
| 主 E2E（开发版） | **42 项断言通过**；修正脚本仍读取旧 `context.windowTitle` 的断言为 `context.window.title` 后通过（产品逻辑正确） | `tests/e2e-artifacts/last-run.json`（已忽略） |
| AI E2E | **25 项断言通过**（开发版；打包版 AI E2E 仍为 25/25） | `tests/e2e-artifacts/ai-last-run.json`、`docs/evidence/iter-2/packaged-ai/` |
| 导出 E2E（开发版） | `npm run test:e2e:export` **38 项断言通过**，0 页面错误 | `tests/e2e-artifacts/export-01-precheck-blocked.png`、`export-02-md-confirm.png`、`export-03-export-done.png`、`export-last-run.json`；副本 `docs/evidence/iter-3/export-e2e/` |
| 导出 E2E（打包版） | `WR_E2E_EXE=release/win-unpacked/WindowRecipe.exe` **38 项断言通过**（19:13:50–19:13:56，用时约 5.3 s） | `docs/evidence/iter-3/packaged-export/`（3 张 PNG + `export-last-run.json`，`packaged:true`） |
| 打包 | `npm run package` 退出码 0；`release/WindowRecipe-1.0.0-x64-setup.exe` **128,663,070 字节**，2026-12-17 19:13:40 生成，SHA-256 `EE160F240F99DAECFB9A9FA4CEF8A2DE997B4AFD0B449F55D917FEA766EE7B5E`（未签名） | 打包日志（后台任务 `pwsh-00d68255e3ff4199` 输出） |
| 打包版彩排（备用热键） | **43/43 断言通过**，34,974 ms；热键响应 开始 31 / 暂停 21 / 继续 17 / 停止 40 ms；录制中内存均值 601.6 MB、CPU 原始均值 30%（32 逻辑核折算约 0.9% 整机）、空闲 746.2 MB | `docs/evidence/iter-3/rehearsal/`（`rehearsal-result.json` + 00–09 PNG） |

### 12.2 本次实测覆盖的功能

- **确定性预检**：在导出对话框打开/切换格式/手动刷新时由主进程重新读取数据库并计算。预检结果含阻塞项、警告/提示、Markdown 降级清单与指纹；四类阻断（缺截图/截图不可读、缺标题/缺描述、未确认、敏感未自查或“已打码”但无有效遮挡，“无敏感信息”但存在遮挡）在 UI 与导出接口均能阻止导出；`EXP_PRECHECK_BLOCKED` 带问题列表；`EXP_PRECHECK_STALE` 在预检后数据/截图变化时拒绝用旧指纹导出；问题项可“定位步骤”。
- **PDF**：由 Electron `printToPDF` 真实打印，A4 分页（8 步示例输出 **8 页**），页眉/页脚（页码“第 N / 8 页”）、加粗、颜色、高亮、上标引用 `[1]`、文末批注框、烘焙后的矩形/箭头/文字标注与马赛克均保留。开发版样本 `配置 Python 开发环境-20261217-1903.pdf` 973,481 字节；E2E 导出 973,483 字节；文件头 `%PDF-`。人工抽查第 1、4、7 页（`docs/evidence/iter-3/ui/i3-pdf-page-1.png`、`-4.png`、`-7.png`）。文字标注为烘焙位图的一部分，不是可选文本。
- **HTML**：单文件自包含，`<style>` 内联、无 `<script>`、无外链资源，CSP 为 `default-src 'none'; img-src data:; style-src 'unsafe-inline'`；8 张截图以 base64 PNG 内联（1280×720 均可加载），颜色（如 `#B45309`/`#2563EB`）、高亮 `<mark>`、批注 `[1]` 与批注框保留；不含原始 canvas，文字标注与马赛克已烘焙进图（E2E 断言标注文字“注意：先确认提示符”不在 HTML 中、图片含烘焙结果）。用 Edge 无头渲染 1000px 宽验证布局与样式（截图 `docs/evidence/iter-3/ui/i3-html-step4.png`）。开发版样本 HTML 1,634,452 字节（截图多为 base64，体积较大）。
- **Markdown**：导出前列出降级项：`MD-COLOR`（步骤 1、5）、`MD-HIGHLIGHT`（步骤 2、3、4、6）、`MD-COMMENT`（步骤 4），需逐项勾选或以“全部确认”确认后才能点击导出；产物为 `.md` + `<同名>.assets/step-NN.png`（8 张烘焙 PNG，含马赛克与标注）；正文保留纯文本/标题层级、加粗、图片相对链接与批注文字（`> **批注 [1]**`）；验证了 `python -m venv .venv`、`**pip install requests**`、`pip freeze &gt; requirements.txt` 等转义/合并正确。**马赛克与图片标注不降级**（仍烘焙为图片），含有效马赛克时 Markdown 不阻断导出——这是对计划“含有效马赛克阻断 Markdown”约束的有意取舍：所有输出格式都不泄露已打码区域，Markdown 的损失只在版式（颜色/高亮/批注锚点），故纳入逐项确认而非阻断；须在作品说明与安全说明中如实说明。
- **导出记录与并发限制**：`export_jobs` 记录 `pending/running/completed/failed/cancelled`（迁移 v3 重建约束以支持 cancelled）、格式、路径、警告 JSON、错误码、起止时间；历史 API 最多返回最近 50 条，UI 列出成功/失败/取消及警告数，并可“定位文件”（主进程 `shell.showItemInFolder`）。同一教程正在导出时不允许再次启动（返回 `VALIDATION_FAILED`），导出任务经内部队列顺序执行；重复内容导出自动生成 `-2`、`-3` 文件名，不覆盖旧文件。
- **文件名与路径**：默认输出到 `<用户数据目录>/exports/`（例如 `%APPDATA%\windowrecipe\exports`，测试为临时目录），名称为 `{安全化教程标题}-{yyyyMMdd-HHmm}`；非法字符替换为空格、截断到 60 个码点、Windows 保留名（CON/PRN/AUX/NUL/COM1…）兜底“未命名教程”；最长路径超限时缩短基础名重试；`.tmp` 临时文件/目录写入后原子改名，失败清理，不留下半成品；PDF/HTML 写到根目录，Markdown 写 `.md` 与 `.assets/` 目录。
- **安全与数据边界**：导出在主进程重新预检并重新烘焙，不信任前端传入的文件路径；HTML/Markdown 文本经过转义（`<script>` 等不会原样注入）；导出产物只含烘焙后 PNG 与文本，不携带 API Key、原始未打码截图；`tutorials.last_export_at` 仅在成功时更新；导出不改变步骤 revision/确认与来源。
- **编辑器入口**：编辑器顶部“预检与导出”打开对话框；导出前会先等待未保存改动写入，存在冲突/保存失败时禁止导出并提示；预检/导出/降级确认/导出中/完成/失败/取消/记录列表状态均有对应 UI（截图 `docs/evidence/iter-3/ui/`：`i3-02-export-pdf-precheck.png`、`i3-03-export-pdf-done.png`、`i3-04-export-md-confirm.png`、`i3-05-export-all-done.png`、`i3-06-export-md-fixed.png`）。

### 12.3 开发过程中修复的问题

1. `readPngSize` 原先只读 IHDR 就接受图片，无法发现被截断的 PNG；现校验 PNG 签名、最小长度并定位完整 IEND 块（`tests/unit/export-rules.test.ts` 覆盖）。
2. `sanitizeExportBase` 对 Windows 保留名（如 `CON.mp4`）未识别；现检查去扩展名后的主名。
3. Markdown 转义过度导致 `python -m venv .venv` 被写成 `python \-m venv \.venv`、相邻同格式片段被拆成 `**pip install ****requests**`；已改为按需转义、先转义 `&` 再转换 `<`/`>` 为实体、合并相邻相同 mark 的文本节点，并在 UI 以修复后的构建重新导出、逐行核验。
4. 测试脚本问题（非产品缺陷）：导出一轮中把“HTML 中应出现标注文字”作为必含项（实际标注已烘焙进图，HTML 文本不应出现）、颜色/高亮文本节点有加粗而无法整段匹配（改查 `style`/`<mark>`）、`locateFile` 在断言中真实调用会打开资源管理器（改为检查“定位文件”按钮可用，定位 API 由单测覆盖）；主 E2E 中窗口切换上下文仍按旧字段读取；彩排脚本原先硬性要求“共 3 步 / 共 2 步”，而录制开始时若前台不是靶机会先记录一个 `window_switch` 上下文步骤——现改为按“实际操作步骤 3 个（连点合并、点击输入、手动补一步）”断言，打包版彩排因此 **43/43** 通过（`window_switch` 上下文步骤有真实截图并被保留）。
5. 导出服务 / 运行时曾修复类型错误（`newId('exp')` 前缀须在 `IdPrefix` 中、未使用导入、`statSync` 等）；`tsc` 已通过。

### 12.4 边界与未验证项（不得略过）

1. **未覆盖安装到用户当前已安装副本**：本机仍运行迭代二/更早的安装版（用户环境，未动）；当前新安装包位于 `release/WindowRecipe-1.0.0-x64-setup.exe`，打包版验证使用 `release/win-unpacked/` 与 `WR_E2E_EXE`。迭代三未执行安装→默认数据目录→卸载的完整干净验收；迭代一“干净应用状态 38/38”仍是旧包历史证据。
2. **未重做全新 Windows 测试账户/VM**；`npm run package` 的静默安装、SmartScreen 弹窗文案目视、卸载残留检查等仍以迭代一记录为准，不代表新包已验证。
3. **真实外部 AI 供应商仍未验收**；导出/预检本轮未改 AI 逻辑，相关边界沿用 §11。
4. **没有另存为/覆盖确认对话框**：导出统一写入 `<用户数据目录>/exports/`，同名自动加后缀，不覆盖已有文件；这是与开发方案中“另存为并可确认覆盖”的偏差，优点是确定、可测、不会覆盖原文件与既有成品。
5. **Markdown 降级口径偏差**：见 12.2，含有效马赛克时 Markdown 不阻断（烘焙进 PNG 并保留），仅颜色/高亮/批注锚点需确认；HTML/PDF 始终烘焙马赛克。该取舍需在最终文档明确，评审如要求“含马赛克阻断 Markdown”，可配置/改为阻断。
6. PDF 由 Chromium 打印引擎生成，无法对每页做像素级自动化断言；已做结构断言（文件头、页数、文本与图像存在）与人工抽查 3 页截图；未做打印对话框、彩色打印耗材等实机打印验证。HTML 只在 Edge（Chromium）验证，未在 Firefox/Safari/移动端逐像素验证（CSP 禁止脚本，理论上无交互）。
7. 单次导出仅限一个任务；未测超大教程（>50 步 / >100 MB 图片）、低磁盘空间/断电、导出期间关闭窗口、移动/删除已有导出文件后的定位失败提示（代码有处理但未逐一自动化）。
8. 作者本人 3 分钟演示视频（含实际口述/操作演示）、5 分钟人工彩排、最终作品说明文档与 AI 使用说明定稿仍未完成；脚本草稿不能替代真人视频与签字记录。

### 12.5 复现方式

- 常规：`npm run verify` → `npm test` → `npm run build` → `npm run test:e2e` → `npm run test:e2e:ai` → `npm run test:e2e:export`（后四个均可独立，需先构建；E2E 各自使用临时数据目录，AI E2E 自动起 mock 服务）。
- 打包版导出 E2E：先 `npm run package`，再
  `$env:WR_E2E_EXE="D:\个人作品\windowrecipe\release\win-unpacked\WindowRecipe.exe"; $env:WR_E2E_OUT="D:\个人作品\windowrecipe\docs\evidence\iter-3\packaged-export"; npm run test:e2e:export`
- 打包版彩排（本机已有安装版占用默认热键时）：先创建证据目录，再
  `$env:WR_REHEARSAL_EXE="D:\个人作品\windowrecipe\release\win-unpacked\WindowRecipe.exe"; $env:WR_REHEARSAL_ALT_HOTKEYS="1"; $env:WR_REHEARSAL_PORT="9338"; $env:WR_REHEARSAL_EVID="docs/evidence/iter-3/rehearsal"; npm run test:rehearsal`
- 示例导出产物（开发版样本，含修复后的 Markdown）：`docs/evidence/iter-3/examples/`（PDF 973,481 B、HTML 1,634,452 B、MD 1,916 B 及其 `.assets/` 8 张 PNG）。
- 打包版导出 E2E 证据摘要：`docs/evidence/iter-3/packaged-export/export-last-run.json`（38 passed、`packaged:true`、exports：`exp_2mxf0by3x854` PDF 973,483 B、`exp_et7geg64enfg` MD 1,932 B、`exp_6qfb4awrrh62` HTML 1,634,452 B）。

## 13. 迭代四：录制增强与界面重构（2026-12-17 21:45–22:50）

### 13.1 范围与实现

按用户实测反馈与确认（四项：录制常用操作都采集并提供详细/精简开关；操作前+操作后双帧、默认操作后并可切换；侧栏改为教程库/开始录制/AI 助手/导出记录/回收站+设置，导出记录保留独立模块；品牌改 `#131926` 深蓝黑+白主调）完成：

- **录制采集**：新增右键点击、拖拽、滚轮合并、导航按键段、独立窗口切换；保留左键点击合并、输入段附着、快捷键与密码保护；由点击触发的窗口切换并入上下文，过滤 WindowRecipe 自身窗口（主窗/悬浮窗）上的点击；HUD 改为非聚焦胶囊（默认收起、悬停展开、拖动并记忆位置、防捕获保护、不进入截图/步骤）；截图采用“操作前立即预留 + 操作后界面稳定探测（上限约 1.2 s）”双帧；扩展键码与滚轮方向映射补齐；`uiohook` 输入监听改为 `InputSink` 回调。数据库迁移 v4 `actions_pointer_scroll_key` 重建步骤与历史表以允许新动作类型并保留 `confirmed_at` 等字段；最新迁移序列为 v1 初始、v2 `step_confirmed_at`、v3 `export_jobs_cancelled`、v4 `actions_pointer_scroll_key`。
- **界面**：`App.tsx` 六入口侧栏；`LibraryPage` 精简首页（醒目开始录制/加载示例/AI 状态）；新增 `StartRecordingPage`（详细/精简模式、保留操作前帧、开始按钮）；`SettingsPage` 支持 `ai` 模式独立渲染 AI 助手页、快捷键留在设置；新增 `ExportsPage`（独立历史、定位文件、打开教程）；`RecordingHud` 收起/展开重写；`EditorPage` 截图区新增操作前/后帧切换；新增 `theme.css` 以深蓝黑 + 白为主色、冷蓝/紫/琥珀/红/绿为功能色的主题。
- **测试基础设施**：新增 `tests/e2e/run-e2e-recording.mjs`、自建 WPF 靶机 `tests/e2e/fixtures/recording-v2-target/`、`tests/e2e/tools/OsInput.cs`（原生鼠标/键盘/滚轮回放与前台窗口聚焦辅助）；`run-e2e.mjs` 导航更新为“设置”；`run-e2e-export.mjs` 增加“导出记录独立页”阶段；`m1.mjs` 适配收起式 HUD 与自动收起；`package.json` 增加 `test:e2e:recording` 脚本；录制单测 20→28 项。

### 13.2 验证结果（最终代码，Prettier 格式化后）

| 验证项                                                     | 结果                                                                                                                                      | 证据                                                                                                                              |
| ---------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| `npm test`（Vitest）                                       | **105 项全部通过 / 7 个文件**（shared 19、iteration2 规则 17、aiClient 11、db 7、recording 28、export 规则 15、export 服务 8）             | `docs/evidence/iter-4/logs/verify-final.log`                                                                                      |
| `npm run verify` / `npm run format:check`                  | 通过（typecheck、lint、105 单测、electron-vite 生产构建、UIA 助手编译、格式检查）                                                           | 同上及本地 `format:check` 输出                                                                                                    |
| 主 E2E `npm run test:e2e`（开发版）                        | **42/42 断言通过**                                                                                                                        | `docs/evidence/iter-4/logs/main-dev-e2e.log`                                                                                      |
| AI E2E `npm run test:e2e:ai`（开发版）                     | **25/25 断言通过**                                                                                                                        | `docs/evidence/iter-4/logs/ai-dev-e2e.log`                                                                                        |
| 录制增强 E2E `npm run test:e2e:recording`                  | 开发版 **35/35**；`win-unpacked` 打包版 **35/35**；覆盖安装后的安装版 **35/35**                                                            | `docs/evidence/iter-4/logs/recording-{dev,packaged,installed}-e2e.log`                                                           |
| 导出 E2E `npm run test:e2e:export`                         | 开发版 **41/41**；打包版 **41/41**；安装版 **41/41**（新增导出记录独立页/打开教程阶段）                                                    | `docs/evidence/iter-4/logs/export-{dev,packaged,installed}-e2e.log`                                                              |
| 彩排 `npm run test:rehearsal`                              | 开发版 **42/42**（34,594 ms）；`win-unpacked` **42/42**（33,252 ms）；安装版 **42/42**（31,897 ms）                                       | `docs/evidence/iter-4/rehearsal/{packaged,installed}-rehearsal-result.json`、`docs/evidence/iter-4/logs/rehearsal-{packaged,installed}.log` |

录制增强 E2E 的 35 项断言覆盖（实际名称可读 `recording-dev-e2e.log`）：靶机前台；开始录制后主窗隐藏；HUD 收起约 176×40、右上角、不可获取焦点、收起时不渲染操作按钮；悬停展开显示“补一步/暂停/停止”且不抢焦点；点击 HUD “补一步”只新增 1 个手动步骤且不改变前台窗口；移出约 2 秒自动收起；HUD 拖动到新位置并持久化、再拖回；第二测试窗口独立切到前台；HUD 启用防捕获保护；HUD 暂停/继续/停止均不产生步骤（9→9）；详细模式 9 步类型为 `manual, click, click, right_click, drag, scroll, click, key, window_switch`；输入 `abc` 附着到点击、两次 PageDown 合并为一步 key、4 次滚轮合并为一步 scroll（4 格）、拖动生成 drag 并记录距离 117、独立窗口切换标题正确；所有主截图与操作前帧落盘，普通操作记录操作前帧 7/9；输入步骤操作前/后画面不同；编辑器显示前后帧切换、操作前画面可加载（宽 2560）并可切回操作后；精简模式与关闭前帧偏好生效并恢复为详细/保留前帧。精简模式下“忽略导航键与滚轮”由单测覆盖。各版 E2E/彩排均 0 页面未捕获错误。

彩排指标（真实热键 + 真实键鼠 + 隔离数据目录）：打包版热键（开始/暂停/继续/停止）38/29/38/42 ms，录制中内存均值 622.6 MB、CPU 原始均值 6.7%（32 逻辑核折算整机 0.2%）、空闲 693.8 MB；安装版 34/23/25/36 ms，内存均值 621.6 MB、CPU 原始 27.7%（整机 0.9%）、空闲 687 MB。两次彩排均为 42/42 断言通过，录制教程含 3 个操作步骤（3 连点合并 click、输入 `hello world` 附着 click、manual 补录），截图文件真实存在且非空，返回教程库后停留 2 秒不被拉回编辑器，回收站移入/恢复/彻底删除通过。

### 13.3 打包、覆盖安装与真实数据迁移保护

- `npm run package` 通过（build + 编译 UIA + NSIS）。最终安装包 `release/WindowRecipe-1.0.0-x64-setup.exe`：**128,674,795 字节**，2026-12-17 22:39:57 生成，SHA-256 `D1BDC7D9EF680E090DDED1D3F74ADB06FBF521F7A9518A069430C02128EE4A7A`；`release/win-unpacked/WindowRecipe.exe` 文件版本 1.0.0；打包版与仓库的 `resources/UiaHelper.exe` SHA-256 一致（`6E508B200131DFF1B1E12D4EC7E3CBE3EFB6DE3B8787F08E9F5F573A178D43EA`）。打包日志见 `docs/evidence/iter-4/logs/package-final.log`。
- **2026-12-18 图标更新后重建**：旧版墨绿色应用/托盘图标替换为深蓝黑 `#131926` 渐变底 + 白色 W + 蓝紫录制点；新资源哈希 `icon.png` `A7D0F472…494C`、`tray.png` `69FA0508…CC62`、`tray@1.5x.png` `4880489A…F697`（详见 `docs/evidence/iter-4/icon/README.md`）。`npm run package` 重新打包（日志 `docs/evidence/iter-4/logs/icon-repackage-20261218.log`）生成**新安装包**：**128,817,153 字节**，2026-12-18 20:06:49 生成，SHA-256 `9A564FED372034844E4BFE6F9E52E71A707812F39314D99EA5E1C1F03BEEB8A5`；`resources/UiaHelper.exe` 随构建重新编译，哈希变为 `24C3D78D0ED53BDC3820A010EB3FCB7345719EF89985597FC24E8A8A1BE82036`（源码未改），打包版主 exe SHA-256 `88F8455C66B286BC77C6CFD056A8C3AA8EC16FC670C58F2BF606144E5D0789D2`。已关闭旧进程后 `/S` 覆盖安装退出码 0；安装版图标/托盘资源/UiaHelper/主 exe 哈希均与打包版一致，从安装版 exe 提取的图标确认为新深蓝黑图标。**本次仅资源与图标变更，未修改功能源码，未重跑单测/E2E/彩排**；上述 105 单测、各 E2E 与 42/42 彩排结果均来自 2026-12-17 迭代四功能构建（即旧安装包记录）。
- **覆盖安装成功**：先关闭用户旧安装版实例（5 个进程，不删数据），再 `/S` 静默安装新包到 `C:\Users\王骐\AppData\Local\Programs\WindowRecipe`，退出码 0；安装版 exe 与 UiaHelper 哈希与打包版一致。安装版上录制 E2E 35/35、导出 E2E 41/41、彩排 42/42 全部通过。§12.4/旧 README 中“迭代三新包未覆盖安装”是历史事实，本轮已覆盖安装为迭代四最终包。
- **用户数据保护**：本轮没有用默认数据目录运行新版，也未读写/迁移用户真实 `%APPDATA%\windowrecipe`。把该目录完整复制到 `_work/userdata-migration-check` 后，以安装版 exe + `WR_USER_DATA_DIR` 指向副本启动：`windowRecipe.tutorials.list(...)` 返回 ok、4 个教程全部保留（标题同迁移前），副本 SQLite `PRAGMA user_version=4`，`steps` 表 DDL 含 `right_click`。详见 `docs/evidence/iter-4/migration-check.txt`。用户首次在默认目录打开新版时会执行同样的 v3→v4 迁移。
- **界面与证据（只提交脱敏文件）**：应用界面截图 `docs/evidence/iter-4/ui/01-library-empty.png` 至 `08-hud-expanded.png`（新侧栏/首页/开始录制/AI 助手/导出记录空态/设置/HUD 收起与展开；截图为开发版隔离数据目录）；安装版导出对话框与有数据的导出记录页截图在 `docs/evidence/iter-4/exports/`。录制 E2E 的完整桌面截图包含用户桌面和个人内容，只保留在本地忽略目录 `_work/iter4-*/` 与 `tests/e2e-artifacts/`，**不进入公开仓库**；仓库只保留其断言日志与脱敏小图。

### 13.4 取舍、偏差与仍待验证的边界

1. **安装版验收范围**：安装版跑了录制 E2E、导出 E2E 与彩排；主 E2E、AI E2E 只在开发版跑过（代码相同且开发版与 `win-unpacked` 均通过 105 单测构建）。未做全新 Windows 账户/VM、第二台机器、卸载残留与 SmartScreen 弹窗目视验收。当前机器保留安装版，可直接体验。
2. **新增采集能力的边界**：不采集鼠标移动/悬停、中键与侧键、OCR/自绘控件文字；密码框与不可读控件不保存明文；独立窗口切换需约 350 ms 检测/500 ms 停留，极短暂切换可能合并或忽略；滚轮/按键按时间窗口合并，具体阈值在 `src/shared/constants.ts`；操作前帧每个操作可能多一张截图，可在开始录制页关闭；操作后帧等待界面稳定上限约 1.2 s，持续动画下不保证像素级稳定。
3. **HUD 取舍**：因非聚焦透明窗口上 CSS `-webkit-app-region` 拖动会抢焦点/不可靠，拖动通过 pointer 事件+IPC `hud:setBounds` 实现，需要按住胶囊拖动点；HUD 在全屏独占应用/多显示器/远程桌面下的可见性与鼠标悬停未逐一实测。防捕获保护和未出现在抽查截图中已验证，不保证所有第三方录屏/截图工具都同样行为。
4. **精简模式**：E2E 仅验证偏好保存/恢复，精简模式录制行为（忽略导航键与滚轮）由单测覆盖；拖拽/右键在精简模式下的取舍以源码 `isActionEnabled`/控制器逻辑为准，未在 E2E 做完整精简实录。
5. **迁移版本号纠正**：此前摘要和旧 README 曾写“迁移版本 3/迁移 v4 重建 export_jobs”等不一致说法；实际 `src/main/db/migrations.ts` 为上述 v1–v4。`export_jobs` 的最终表结构由 v3 迁移重建（含 cancelled 状态），v4 仅处理步骤动作类型/历史表重建，不改 AI/导出逻辑。真实默认数据只做副本冒烟，未在真实目录上实际启动新版。
6. **未涉及/未复测**：真实外部 AI 供应商、多显示器/不同缩放（当前开发机单屏 150%）、长时录制稳定性与资源浸泡、崩溃/断电恢复、旧导出文件自动清理、超大教程/磁盘不足；录制采集扩展后的**第三方应用（Office/浏览器/IDE）控件名可读性与描述质量**未做系统走查，读不到名称时仍回落到“目标区域/控件”类通用描述。3 分钟演示视频、5 分钟人工口述彩排、最终五件套文档定稿仍未完成。
7. **测试事故与恢复**：一次彩排输出误写到 `docs/evidence/iter-1/rehearsal`，已 `git restore` 恢复历史证据；此后本轮证据只写入 `docs/evidence/iter-4/` 与忽略目录。测试从未使用用户已打开的窗口作为靶机。

### 13.5 复现命令与证据索引

- 常规：`npm run verify`、`npm test`、`npm run format:check`、`npm run test:e2e`、`npm run test:e2e:ai`、`npm run test:e2e:recording`、`npm run test:e2e:export`（均需先构建；`test:e2e:recording` 会编译并启动自建 WPF 靶机，需 Windows PowerShell/.NET Framework csc；所有 E2E 使用临时数据目录）。
- 打包版：`$env:WR_E2E_EXE="D:\个人作品\windowrecipe\release\win-unpacked\WindowRecipe.exe"; npm run test:e2e:recording`（导出 E2E 同样支持 `WR_E2E_EXE` 与 `WR_E2E_OUT`）；`$env:WR_REHEARSAL_EXE="...release\win-unpacked\WindowRecipe.exe"; $env:WR_REHEARSAL_ALT_HOTKEYS="1"; npm run test:rehearsal`。
- 安装版：把 `WR_E2E_EXE`/`WR_REHEARSAL_EXE` 指向 `C:\Users\<用户名>\AppData\Local\Programs\WindowRecipe\WindowRecipe.exe`，并把 `WR_E2E_OUT`/`WR_REHEARSAL_EVID` 指向独立输出目录（不要指向 `docs/evidence/iter-1/`）。
- 证据目录：`docs/evidence/iter-4/`（`ui/` 应用截图 8 张、`exports/` 安装版导出对话框与导出记录页、`rehearsal/` 打包版与安装版结果 JSON、`logs/` 各 E2E/彩排/verify/package 日志、`migration-check.txt`）；更完整的实现说明见 `docs/iterations/iter-4-recording-ui.md`。

## 14. 迭代五：AI 帮检查（只读审校 + 可选视觉图文核对）（2026-12-18）

### 14.1 范围与实现摘要

- 用户目标：AI 不只帮写初稿，还能**帮用户检查教程**——整篇或当前步骤；检查 A 事实一致性、B 步骤完整性、C 图文一致性、D 表达与可读性；每条发现给清问题、依据、建议与证据类型（文字依据/图片依据/推断），明确不编造“没看到”的结论，**只帮检查、不悄悄改**。
- 新增 `src/main/services/ai/aiReview.ts`（`AiReviewService`：只读快照、文本审校、可选视觉核对、本地烘焙截图、zod 校验、限制与取消）；`src/main/services/ai/aiClient.ts` 支持多模态 `image_url` 内容；`aiSettingsService.ts` 增加独立视觉模型配置/清除/测试连接（视觉 Key 独立加密、不回显）；`src/main/index.ts` 创建共享 `ElectronBaker`、注入 `AiReviewService`，`ipc.ts` 新增 `AI_TEST_VISION_CONNECTION`（发 1×1 测试图）与 `AI_REVIEW`；`preload/index.ts` 暴露 `ai.testVisionConnection`、`ai.review`；`src/shared/types.ts` 增加相关类型与字段。
- 只读保护：`AiReviewService` 不调用任何写入方法、不写 `ai_runs`/`step_revisions`、不改变步骤 revision/状态/来源/敏感自查/确认状态/草稿；结果仅保存在弹窗内存中，关闭即丢；界面无“应用/自动修复”按钮。
- 隐私：文本检查发教程标题/简介、步骤标题/描述/事件摘要（输入摘要不含密码原文）、默认不发窗口标题；视觉检查**必须**用户本次勾选“允许发送本次检查范围的截图给视觉模型”、且视觉模型已配置，才逐张发送**本地已烘焙标注与马赛克后的 PNG**（操作后帧，每次最多 15 张；最多检查 40 步），不发原图、原始标注 JSON、坐标、Key 或其他教程。每次打开弹窗默认不勾选授权；视觉配置与文本配置分离；AI 初稿仍只发文字。
- 提示词：要求结合流程顺序与上下文判断，不凭单一截图断言“未执行/图文不符”；分屏/多窗口只看到一部分画面时，看不到的只能作为低置信推断或保持不判断；`evidenceType=image` 仅用于截图直接可见的矛盾。界面显示四个维度的已检查/未检查/部分检查、原因，发现可“定位步骤”。
- UI：AI 助手页新增“视觉模型（用于图文一致性检查）”配置卡（保存/测试连接/清除 Key/状态）；新增 `AiReviewDialog.tsx`（范围切换、按次授权、四维度覆盖卡、严重程度/类别/证据标签、依据折叠、仅定位、只读提示）；`EditorPage.tsx` 顶部新增“AI 帮检查”按钮（打开前先完成草稿保存；AI 运行/冲突/保存失败时给出提示或禁用），`theme.css` 增加相应样式。未引入新依赖。
- 视觉模型测试连接会真正发送一张 1×1 PNG；不配置视觉模型时只做文字检查，并在图文卡明确显示“未进行图文核对”。

### 14.2 自动化与构建验证（最终构建，2026-12-18 21:00 后）

| 项目 | 结果 | 备注 |
| --- | --- | --- |
| `npm run verify` | 通过 | typecheck、lint、112 项单测、生产构建；`npm run format:check`、`npm run build:uia` 另行通过（`build:uia` 每次重编的 PE 时间戳不同、哈希会变；安装包内 `UiaHelper.exe` 哈希见 §14.3，发行前已恢复为打包时使用的同一二进制） |
| 单测 | **112 项通过 / 8 个文件** | 原 105 项 + `tests/unit/aiReview.test.ts` 7 项（只读保护、证据类型、未授权不发图、视觉未配置/失败降级、分屏/流程意图提示词等）；`recording 28`、`aiClient 11`、`aiReview 7`、`shared 19`、`iteration2 17`、`db 7`、`export 规则 15`、`export 服务 8` |
| 主 E2E `test:e2e` | 42/42 | 开发版、打包版、安装版均通过 |
| AI E2E `test:e2e:ai` | 25/25 | 开发版、打包版、安装版均通过 |
| 导出 E2E `test:e2e:export` | 41/41 | 开发版、打包版、安装版均通过 |
| 录制增强 E2E `test:e2e:recording` | 35/35 | 开发版、打包版、安装版均通过 |
| **AI 帮检查 E2E `test:e2e:review`** | **35/35** | 新增，开发版、打包版、安装版均通过；内置本地 mock OpenAI 兼容服务（文本 + 多模态） |
| 彩排 `test:rehearsal` | 42/42 | 打包版 35,111 ms（热键 33/28/29/68 ms；内存均值 621.3 MB；CPU 整机约 0.7%；空闲 699.6 MB）；安装版 33,827 ms（37/22/17/58 ms；613.2 MB；CPU 0.4%；空闲 686.4 MB）。均为备用热键模式（安装版/默认热键被占用） |

`test:e2e:review` 的 35 项断言：设置页保存文本/视觉模型并测试视觉连接（mock 收到握手且带 1 张图）→ 打开 AI 帮检查默认整篇、默认不授权 → 仅文字检查（只发 1 次 `review-text`，无图片、不发视觉请求；A/B/D 已检查、C 未检查并说明“尚未同意发送截图给视觉模型”；能区分文字基据/推断；只读基线前后一致、`ai_runs` 不增加）→ 定位步骤（关闭弹窗并选中对应步骤）→ 仅当前步骤 + 勾选授权（发 1 次文字请求与 1 次视觉请求 `mock-vl`、带 Key、`imageCount=1` 且为 `data:image/png;base64,`；C 显示已核对 1/1 张图；出现图片依据/视觉发现；只读保持）→ 关闭 AI 后打开弹窗显示不可用原因、开始按钮禁用且零请求 → 0 页面错误。结果：`docs/evidence/iter-5/review/review-e2e-result.json`：`passed=35`、`mockRequests=4`（`handshake:1, review-text:2, review-vision:1`）、`errors=[]`（安装版；打包版与开发版同样 35/35）。

> mock 仅验证请求协议、授权开关、数据最小化、结构化结果渲染、错误与降级；不代表真实模型识别截图的能力。

### 14.3 打包、覆盖安装与核验

- `npm run package` 成功：`release/WindowRecipe-1.0.0-x64-setup.exe` **128,826,910 字节**，2026-12-18 21:00:26，SHA-256 `E26536B38DC4EAC6D8333CBA7C8C31A14E499882192170E8E129519117F0A5FF`。
- `release/win-unpacked/resources/UiaHelper.exe` SHA-256 `9B656B56126097F500D5D4899B46FBB5BAB820FE9DCE29AD0BFDA886572C4608`（UIA 助手源码本轮未改，重编后哈希随构建变化；此前的 24C3D7…/6E50…/9B65… 等为历史构建）。
- 静默覆盖安装（`/S`）退出码 0 到 `C:\Users\王骐\AppData\Local\Programs\WindowRecipe`；安装版 `WindowRecipe.exe` SHA-256 `F707FA697FA3A998BD470D38613CA5DC9A3148B5F547225FA655EC1DE0B7F9F8` 与 `win-unpacked` 一致；安装版 `UiaHelper.exe` 哈希同上；`icon.png`/`tray.png`/`tray@1.5x.png` 哈希与仓库一致。产品版本仍 1.0.0.0。
- 安装版 exe 上重跑：主 E2E 42/42、AI E2E 25/25、导出 E2E 41/41、录制增强 E2E 35/35、AI 帮检查 E2E 35/35、彩排 42/42。全部使用隔离/临时数据目录与自建靶机，未改写真实用户默认数据；本轮无数据库迁移（schema 仍 v4）。无遗留应用进程。

### 14.4 开发过程修复与偏差

- E2E 首跑使用过期 `out/` 构建导致视觉字段缺失 → 重建后通过；后续打包/安装版使用最终构建复验。
- `tests/e2e/run-e2e-review.mjs` 未使用变量导致 lint 失败 → 修正后 `format:check`/`lint`/`typecheck`/`build`/verify 全部通过。
- TypeScript 属性名（`selectedStepId` → `selectedId`）、单测夹具（`context`、`visionRuntimeConfig=null`、`evidenceType` 默认值、期望文本）均已在提交前修正。
- 不可用态截图曾因弹窗淡入动画发虚 → E2E 等待 450 ms；最终界面证据取自安装版运行产物。
- 提示词与隐私文案经两轮修订：明确分屏/多窗口/流程中间瞬间不可作为“缺失/失败”依据；界面与 README 规则 6 同步为“初稿不发送截图，AI 帮检查经逐次授权才向视觉模型发送烘焙图”；历史迭代文档不改。
- 更早讨论但**本轮未实现**：AI 教程级结构建议（合并/拆分/补步骤建议）与质量总览面板。本轮只交付“AI 帮检查”（只读审校，视觉核对为可选授权）；不含自动重写、检查历史、OCR、本地图像识别。

### 14.5 边界与未验证项（不得略过）

1. **真实外部 AI 与真实视觉模型未验收**：所有 AI 相关测试使用本地 mock HTTP 服务；实际文本/视觉供应商对多模态消息格式、严格 JSON、超时与限流的支持可能与 mock 有差异。用户需自行配置可用接口并手动验证。
2. **结论依赖模型判断**：可能漏报或误报；`inference` 与“无法确认”是低置信提示，不是确定性结论。空结果只表示模型未发现明显问题，不代表教程不存在错误。
3. **视觉范围限制**：最多 40 步文本检查、15 张视觉图；超出部分明确标记未检查；仅操作后帧、仅烘焙后的图和步骤文字；截图只覆盖单一瞬间，分屏/多窗口/多显示器未验收；操作前帧不发送。
4. **只读且不落库**：结果只在内存弹窗，关闭即消失；无历史、无导出、无一键修改；保存状态不受检查影响；步骤被并发修改时快照可能稍旧（打开前会等待保存），界面不保证实时同步。
5. **无 OCR/本地识别**：未配置视觉模型时不做任何图片判断，不用文本推断假装图文核对；视觉模型失败/超时/非法 JSON 显示未完成原因，不编造结果。
6. **界面/兼容**：窄屏、1024px 最小宽度、多 DPI/多显示器的逐像素走查未做；沿用纯文本单步与整篇检查，不提供跨步骤自动分批合并。
7. **历史遗留不变**：作者本人 3 分钟演示视频、5 分钟人工口述彩排与最终五件套文档定稿仍待完成；全新 Windows 测试账户/VM、多显示器/长时稳定性、崩溃恢复、第三方应用控件名可读性、超大导出/磁盘不足等仍在未验收清单。真实默认数据目录未被本轮自动化测试打开。
8. **安装包不签名**；`release/` 未纳入 Git 仓库。

### 14.6 复现与证据索引

- 复现：`npm run verify`；`npm run test:e2e:review`；`npm run test:e2e`；`npm run test:e2e:ai`；`npm run test:e2e:export`；`npm run test:e2e:recording`；打包版/安装版通过 `WR_E2E_EXE` 指向 `release/win-unpacked/WindowRecipe.exe` 或 `%LOCALAPPDATA%\Programs\WindowRecipe\WindowRecipe.exe` 并设置独立 `WR_E2E_OUT`；彩排用 `WR_REHEARSAL_EXE`、`WR_REHEARSAL_ALT_HOTKEYS=1`、`WR_REHEARSAL_EVID`。
- 证据目录：`docs/evidence/iter-5/`（`review/` 4 张应用内截图 + `review-e2e-result.json`；`rehearsal/` 打包版与安装版结果 JSON；`logs/` 各套 verify/E2E/彩排/打包日志；`summary.txt`）。完整桌面录屏/彩排截图与 `_work/` 原始产物不入库；实现说明见 `docs/iterations/iter-5-ai-review.md`。

## 15. 迭代六验证记录（AI 整理建议、质量概览、安全与隐私、视觉模型默认关闭）

日期：2026-12-18 晚间。详细实现、取舍与证据索引见 `docs/iterations/iter-6-ai-organize-overview-security.md`。

### 15.1 范围与实现摘要

- **A1 AI 整理建议**：新增主进程 `src/main/services/ai/aiOrganize.ts`（文本模型，最多 6 条合并 `merge` / 拆分 `split` / 补全 `complete` 建议；不发送截图/格式/标注/批注；生成只写 `ai_runs(kind='organize')` 不改教程）+ 编辑页 `AiOrganizeDialog.tsx`（每条建议需二次确认应用；忽略、取消、重新生成；过期 revision 拒绝且不写入；事务内归档旧版）。合并保留主步骤截图/标注并软删除次步骤；拆分为原步骤（保留截图）+ 紧邻的新步骤（无截图）；补全追加无截图步骤；受影响步骤回到 `edited`/敏感 `unchecked`。共享类型/IPC/preload 已增加 `ai.organize`、`ai.applyOrganize` 等契约；`ai_runs` 新增 `review`、`organize` 任务类型（迁移 **v5 `ai_run_review_organize_kinds`**，重建 ai_runs 约束）。
- **A2 质量概览**：新增 `src/main/services/overviewService.ts` + `OverviewPage.tsx`（侧栏 `/overview`）：只读聚合未删除教程/回收站、步骤总数/草稿/已编辑/已确认/确认率/整篇就绪、待处理项（未自查/缺截图/未确认，与预检同口径）、AI 使用情况（总次数、成功/失败/取消、成功率、平均耗时、任务类型分布与最近运行，不含 Key/提示词/正文）、导出任务（总数/完成/失败/取消与格式分布）；刷新仅重算本地数据库，无 AI/网络请求。
- **A3 安全与隐私**：新增 `docs/security-privacy.md`（七节：核心原则、数据与存储、权限与采集范围、AI 与网络传输、人工决定与可逆性、已知边界、文档同步）与应用内 `SecurityPage.tsx`（侧栏 `/security`），逐项说明本地数据、权限、AI 发送/不发送内容、视觉截图双重门槛、只读/可逆边界与已知限制。
- **B1 视觉默认关闭**：`aiSettingsService.ts` 新增独立持久化开关 `visionEnabled`（默认 `false`，需在 AI 助手页视觉模型卡片勾选“启用视觉模型…”并保存）；`visionUnavailableReason()` 在关闭时返回原因，`getVisionRuntimeConfig()` 返回 null；AI 帮检查时 C 图文一致性在未启用/未配置/用户未勾选授权时标“未检查”并写明原因，不发任何视觉请求；每次打开弹窗授权默认不勾选；`aiReview.ts` 写入 `ai_runs(kind='review')` 元数据（供概览统计，不存提示词/正文/结果，仍不改教程内容）；提示词强化分屏/多窗口只判断可见区域与不确定性表述；弹窗、设置页与文档口径已同步（旧“不写 ai_runs”说法已更正）。
- 测试靶机 `tests/e2e/fixtures/input-target/main.js` 增加 `force-renderer-accessibility`，解决打包版彩排中靶机输入摘要偶发为空的问题（非业务代码改动）。

### 15.2 自动化结果（最终工作区）

| 项目 | 结果 | 说明 |
| --- | --- | --- |
| `npm run format:check`、`npm run lint`、`npm run typecheck`、`npm run build`、`npm run verify` | 通过 | 2026-12-18，单测 **10 文件 122 项**（新增 `tests/unit/aiOrganize.test.ts`、`tests/unit/overviewService.test.ts`；`aiReview.test.ts` 增加视觉关闭/授权与 review 元数据断言） |
| `npm run test:e2e` | **42/42** | 开发版；安装版复跑同样通过 |
| `npm run test:e2e:ai` | **25/25** | 开发版；安装版复跑同样通过 |
| `npm run test:e2e:export` | **41/41** | 开发版；安装版复跑同样通过 |
| `npm run test:e2e:recording` | **35/35** | 开发版；安装版复跑同样通过 |
| `npm run test:e2e:review` | **36/36** | 新增视觉默认关闭→界面开启→测试视觉连接（1×1 测试图）→未授权仅文本（0 视觉请求、C 未检查）→按次勾选授权后视觉检查→`ai_runs(kind='review')` 元数据计数、只读保护、定位步骤、关闭 AI 零请求等断言；开发版与安装版均通过 |
| `npm run test:e2e:organize`（新增） | **28/28** | 生成建议不改教程（步骤/截图/状态前后一致）、ai_runs organize 记录、忽略/取消/二次确认应用拆分（3→4，原步骤保留截图、新步骤无图、`edited`/`unchecked`、归档可回滚）、补全（4→5 追加末尾、无图）、两次整理记录且应用不调用 AI、概览统计口径与只读刷新、安全隐私页七节、0 页面错误；开发版与安装版均通过 |

### 15.3 打包、安装与性能口径

- 安装包：`release/WindowRecipe-1.0.0-x64-setup.exe`，**128,841,500 字节**，2026-12-18 21:31:13 生成，SHA-256 **`FC8D241747E9E5FD798815F56875E677B58D32190156618258E0C85384C0D782`**；`win-unpacked/WindowRecipe.exe` SHA-256 `E3FDEAECBD3BEFFD81672E1BDD39DA242022311EBB6EB9B436B5A6341E8084DF`；`UiaHelper.exe` SHA-256 `0D90E9C2B64272E6C73DE064B2A53BDEFDAA0C2DE00D773FB0B7E3E9C9FC1D31`。
- 覆盖安装：`/S` 静默安装到本机后安装目录 `WindowRecipe.exe`/`UiaHelper.exe` 哈希与打包目录一致；安装版上六套 E2E 全部通过（42 / 25 / 41 / 35 / 36 / 28）。
- 彩排（`tests/rehearsal/m1.mjs`，备用热键）：打包版 **42/42**，31,533 ms，热键 38/28/20/65 ms，录制中内存均值 623.5 MB、CPU 原始均值 26%（折算整机约 0.8%），空闲 684 MB；安装版 **42/42**，31,048 ms，热键 23/24/24/63 ms，内存均值 632 MB、CPU 原始均值 13.3%（整机约 0.4%），空闲 740.6 MB。结果 JSON 见 `docs/evidence/iter-6/rehearsal/`。
- 打包版六套 E2E（`WR_E2E_EXE` 指向 `release/win-unpacked/WindowRecipe.exe`）均通过；打包版录制首轮曾在 HUD 拖动断言处偶发失败，单独重跑通过（非业务逻辑变更后复测通过）；打包版彩排两次失败后定位为测试靶机可访问名称不稳定，修复靶机后通过。
- 自动化均使用临时/隔离 `WR_USER_DATA_DIR`；真实默认用户目录未被改写。默认数据仍为旧 schema，首次手动启动 v5 安装版时由迁移器自动重建 `ai_runs` 扩展任务类型；本轮未手工在默认目录执行迁移（如遇问题请先备份 `%APPDATA%\windowrecipe`）。

### 15.4 发现并修复的问题 / 文案纠正

- 整理 E2E：页脚“只生成建议…”不在弹窗 `data-testid` 节点内，改断言页面文本；概览初始期望把“已编辑/草稿”数量写反（拆分新步骤与补全步骤为已编辑，初始三步中保留 2 个草稿），修正期望后 28 项通过；弹窗截图增加动画等待。
- 安全与隐私页：数据与 AI 传输表所在卡片增加跨列样式（`security-card-wide`）避免窄列裁切，截图已复核。
- 文案纠正：README/安全文档不再称“应用无默认远程地址”（实际默认填入 `https://api.deepseek.com`、可改任意兼容服务）；删除“整理建议最多 30 步/14 天”的错误描述（实际发送全部未删除步骤摘要，最多 6 条建议）；更正“AI 帮检查不写 ai_runs”（现写 `review` 元数据，不保存提示词、正文或结果）；`visionEnabled` 默认关闭后，AI 帮检查 E2E 断言与设置页提示同步调整。

### 15.5 已知边界与未验证项

1. **真实外部文本/视觉 AI 仍未验收**：全部端到端使用本地 mock OpenAI 兼容服务（文本/视觉），未向真实收费接口发送请求；外部模型对严格 JSON、中文短句、多模态消息的遵循度可能不同。
2. **AI 整理仅给建议**：应用建议会改变教程结构（合并软删次步骤、拆分/补全产生无截图步骤），需人工重新确认与补图；无“一键全部应用”；过期 revision 冲突拒绝；AI 失败/非法输出不改教程。历史版本可回滚，但不完整到截图级。
3. **质量概览仅本地汇总**：不统计未保存草稿；不推送实时刷新；不替代导出预检。
4. **视觉模型默认关闭**：需显式启用并逐次勾选授权；每次最多 15 张（按现有实现口径）、仅操作后帧烘焙 PNG；不处理分屏/多窗口完整性；无 OCR。真实模型视觉能力未实测。
5. **历史遗留**：作者本人 5 分钟口述彩排、3 分钟演示视频、最终作品说明文档/AI 使用说明定稿；全新 Windows 测试账户/VM、真实密码框/多显示器/长时稳定性/崩溃恢复/超大导出/磁盘不足；C（受控 Agent 工具调用）与 P1 项未实现。
6. 安装包未签名；`release/`、`_work/` 与完整桌面截图不入库。

### 15.6 证据索引

- `docs/evidence/iter-6/ui/`：organize-01…05、review-00…03 共 9 张应用内截图；
- `docs/evidence/iter-6/e2e/`：`final-verify.log`、打包版 AI/导出/录制/审查/整理日志、开发版整理日志、安装版六套 E2E 与彩排日志；
- `docs/evidence/iter-6/rehearsal/`：打包版与安装版 `rehearsal-result.json`；
- `docs/security-privacy.md`、`docs/iterations/iter-6-ai-organize-overview-security.md`；复现命令见迭代六记录 §7 与 README「开发与测试」。

## 16. 迭代七验证记录（白底深蓝黑导出、每步多图、AI 深度成稿）

日期：2026-12-18 晚间（22:00–23:20）。详细实现、取舍与证据索引见 `docs/iterations/iter-7-export-multi-image-ai-deep-draft.md`。

### 16.1 范围与实现摘要

- **白底深蓝黑导出**：`src/shared/rules/exportRender.ts` 三格式导出 CSS 由墨绿改为白底 + 深蓝黑 `#131926` 标题/正文、`#4c64e8` 强调、中性灰蓝分隔线；PDF/HTML/Markdown 共用同一渲染规则。多图步骤在 PDF 中改为 `section.step.allow-break`（`visiblePictures.length > 1` 时允许在图片/图注之间自然分页），单图仍整步避免拆分；HTML 每张图一个 `figure`；Markdown 每图输出一段与同名 PNG 引用。
- **每步多图**：`src/shared/schemas/stepImage.ts` 定义 `StepImage`、`MAX_STEP_IMAGES = 8`、旧数据回退 `effectiveImages()`、`syncStepImages()`、`allStepComments()`；`Step` 增加 `images?: StepImage[]`，`StepContentPatch` 支持 `imageId`。数据库迁移 **v6 `step_images_and_deep_draft`**：新增 `step_images`（每图独立 id/kind/相对路径/宽高/顺序/标注/批注/可选操作前帧）并回填旧主图，步骤归档增加 `images_json`，重建 `ai_runs` 放宽 `kind` 增加 `deep_draft` 与 `images_sent`。仓储/StepService 支持每步 addImage/removeImage/reorderImages 与按 imageId 编辑（归档旧版、`edited`/`unchecked`、`revision+1`、清确认）；预检/导出逐图检查缺失与遮罩并逐图输出。编辑器图片区改名“图片与标注”，含添加、缩略图切换、前移/后移/删除当前图、每图独立标注与前/后帧。
- **AI 深度成稿**：新增主进程 `src/main/services/ai/aiDeepDraft.ts`（`AiDeepDraftService.generate`）：范围 `all`/`step`，上下文为教程标题/简介与步骤标题/纯文本/事件摘要；视觉可用条件为视觉模型已启用 + Key 可用 + 本次弹窗勾选同意，发送前 8 个有图步骤各自第一张结果图的烘焙 PNG（含标注/马赛克、不含操作前帧），否则仅文本；文本模型返回 `{tutorialTitle,tutorialSummary,steps:[{stepId,title,description,tip?}]}`，仅作为建议，不写教程/步骤；只写 `ai_runs(kind='deep_draft')` 元数据（含状态、步数、耗时、错误码、是否/发送图片数），失败不落库正文。IPC 新增 `ai.deepDraft`、`steps.addImage/removeImage/reorderImages`；编辑器新增“AI 深度成稿”按钮与 `AiDeepDraftDialog.tsx`（整篇/当前步骤、默认整篇、默认不授权截图、结果修改前后对照、逐条 `window.confirm` 后通过现有 `tutorials.rename/updateSummary` 与 `steps.update` 应用、旧版自动归档）。
- **设置与说明同步**：AI 助手页视觉模型开关与文案扩展为“AI 帮检查图文核对 + AI 深度成稿截图观察”；安全与隐私页、`docs/security-privacy.md`、README 与限制条目同步（默认不传图、每次同意、最多 8 步、每步首图）。质量概览/设置页/README 增加 `deep_draft` 任务类型说明。

### 16.2 自动化结果（最终工作区 + 打包版 + 安装版）

| 项目 | 结果 | 说明 |
| --- | --- | --- |
| `npm run format:check`、`lint`、`typecheck`、`build`、`verify` | 通过 | 单测 **11 文件 128 项**；新增 `tests/unit/stepImages.test.ts`（legacy 回退、主图同步、批注聚合、多图 HTML/Markdown 与白底深蓝黑）；更新 `tests/unit/db.test.ts`（schema v6、8 张表/9 个索引）与 `tests/unit/export-service.test.ts`（多图烘焙命名与样式） |
| `npm run test:e2e` | **42/42** | 开发版；只改了旧等待文案“截图与标注”→“图片与标注”，回归通过 |
| `npm run test:e2e:ai` | **25/25** | 开发版通过；打包版、安装版复跑通过 |
| `npm run test:e2e:export` | **45/45** | 开发版/打包版/安装版通过；在原导出覆盖上增加多图步骤添加→状态回退→重交自查→确认→HTML 9 张图/白底深蓝黑/无墨绿/Markdown 多图/PDF 分页断言；PDF 实际样例见证据 |
| `npm run test:e2e:recording` | **35/35** | 开发版/打包版/安装版通过（录制增强功能回归） |
| `npm run test:e2e:review` | **36/36** | 开发版/打包版/安装版通过（AI 帮检查视觉关闭/默认不开图/按次授权与只读回归） |
| `npm run test:e2e:organize` | **28/28** | 开发版/打包版/安装版通过（AI 整理建议只给建议/确认应用回归） |
| `npm run test:e2e:deep`（新增） | **31/31** | 开发版/打包版/安装版通过：默认整篇/默认不传图；纯文本只发一次 deep_draft、请求无图、DB 内容未变；逐条确认后应用标题/简介/步骤并回退 `edited`/`manual`、旧版归档；仅当前步骤且勾选同意时发送 1 张烘焙图并返回 `imagesSent=1`；500 失败时报错且当前内容不变、不展示上一次旧结果；添加/前移/删除图片及状态回退；0 页面错误 |

### 16.3 打包、安装与彩排口径

- 安装包：`release/WindowRecipe-1.0.0-x64-setup.exe`，**128,853,750 字节**，2026-12-18 23:15:14 生成，SHA-256 **`AFC792D694C3A6A299BD35A4FD7D382838D6619FD6A455FAC2E6D6A5ECB88DC4`**。
- `release/win-unpacked/WindowRecipe.exe` 与最终安装目录 exe SHA-256 均为 `E68848DAAC10A859A25AFFF398DA84D0B27185FB6985EB6A15201B5BA1A901E6`；未打包的 exe 240,883,200 字节。`UiaHelper.exe`（仓库构建产物、打包版、安装版）SHA-256 均为 `B6989D51A2C871EC3DB2F131BD0BCB705DEAD12B618038B39405245C52E3659F`（11,264 字节）；安装版 `resources/icon.png` 与仓库 `resources/icon.png` 哈希一致（`A7D0F472…494C`）。安装包已用 `/S` 静默覆盖安装到 `%LOCALAPPDATA%\Programs\WindowRecipe`，退出码 0。`release/` 被 `.gitignore` 忽略，不上传 GitHub。
- 打包版/安装版 E2E：以 `WR_E2E_EXE`/`WR_E2E_OUT` 运行上述六套（AI 25、导出 45、录制 35、帮检查 36、整理 28、深度成稿 31）全部通过；日志见 `docs/evidence/iter-7/e2e/{packaged,installed}/`。
- 安装版彩排（`tests/rehearsal/m1.mjs`，隔离目录，备用热键）：**42/42**，总用时 **33,116 ms**；热键开始/暂停/继续/停止 32/14/15/48 ms；录制中内存均值 614.4 MB、CPU 原始均值 35.7%（32 逻辑核折算约 1.1% 整机）、空闲 782.7 MB；结果 JSON 与截图见 `docs/evidence/iter-7/rehearsal-installed/`。打包版彩排未单独重跑（迭代七仅新增导出/多图/深度成稿，不触碰录制主链路；录制增强 E2E 与安装版彩排均通过）。
- 迁移与数据：v6 迁移在开发版隔离目录、打包版/安装版 E2E 临时目录与安装版彩排目录均成功（各环境均从空库或 v5 数据迁移到 v6）；测试使用隔离/临时数据目录与自建靶机，**未改写真实默认用户目录** `%APPDATA%\windowrecipe`（截至交付仍为 schema v5，首次手动启动最终迭代七安装版时会自动迁移到 v6，建议先备份）。旧数据 v5→v6 的 `step_images` 回填逻辑有单测与隔离迁移验证，但未在真实用户目录手工执行。

### 16.4 发现并修复的问题 / 测试脚本调整

- **多图 PDF 分页**：首次导出 8 步教程（第 1 步 2 张图）时第 1 页只有标题、后续步骤各占一页。修复 `exportRender.ts` 对多图步骤加 `allow-break`（单图仍保持整步不拆），并用独立 PyMuPDF 渲染核对：最终 9 页，第 1 页为标题+第 1 步标题+第 1 图，第 2 页为第 1 步第 2 图+正文，第 3 页起为第 2–8 步。
- **AI 深度成稿**：初版弹窗打开时总是默认“仅当前步骤”，改为默认“整篇教程”；失败重新生成时保留旧建议的问题改为发起生成即清空上次结果；这些变化由 `test:e2e:deep` 的默认整篇/纯文本/失败不显示旧结果断言覆盖。测试用 mock 分类器曾把深度成稿提示误判为 AI 初稿，已改为识别“桌面软件教程作者”并返回结构化 deep 结果（mock 仅用于测试，不代表真实模型）。
- **测试脚本**：导出 E2E 的 `assert.equal` 对多图依赖了旧的 `steps.update` 行为进行更新；主 E2E 等旧界面文案“截图与标注”改为“图片与标注”；深度 E2E 截图前等待 450ms 避免淡入半透明；安装版/打包版通过环境变量切换；单测 `stepImages.test.ts` 修正批注 `createdAt` 为 ISO 字符串后通过。
- **文档事故**：改写 README 的辅助脚本曾误用空数组覆盖 README（已立即 `git checkout` 恢复并修正脚本重新应用）；另 PowerShell 读写含中文/引号的源码/测试曾产生乱码，已恢复并改用补丁工具。仓库最终状态以 `git show --stat HEAD` 为准。

### 16.5 已知边界与未验证项

1. **真实外部模型未验收**：AI 深度成稿（文本与视觉）及既有 AI 功能全部只用本地 mock 验证协议、授权与失败路径；未向真实收费 API 发请求，真实模型对 JSON 结构、中文文案、图片理解的遵循度未知，失败时保留教程原文并提示错误。
2. **多图边界**：每步最多 8 张；仅支持通过“添加图片”选择 PNG/JPEG/WebP（不支持粘贴/拖入/跨步移动）；不支持图片级回滚（历史版本只回滚标题/正文/来源）；单张 >4096 长边自动缩放；每图独立标注/批注/前后帧，但旧版本历史不保存多图快照回滚；PDF 多图步骤允许在图片间自然分页，单图步骤尽量整步保留。
3. **AI 深度成稿边界**：仅给建议无“一键全部应用”；文本覆盖范围内所有未删除步骤，视觉观察仅前 8 步、每步第一张结果图；应用标题/正文走现有接口，AI 正文为纯文本，会替换旧富文本并归档；revision 变化时服务端拒绝；仍无本地 OCR。
4. **历史遗留（仍未完成）**：作者本人 5 分钟口述彩排与 3 分钟演示视频 / 最终作品说明文档 / AI 使用说明定稿；全新 Windows 测试账户或 VM 验收；真实密码框遮蔽、多显示器/不同缩放、长时录制、崩溃恢复、超大导出/磁盘不足；C（受控 Agent 工具调用）与 P1 项（OCR 打码、诊断包、每日备份恢复）未实现。
5. 安装包未签名（SmartScreen 可能提示）；`release/`、`_work/` 与完整桌面截图不入库。

### 16.6 证据索引

- `docs/evidence/iter-7/ui/`：迭代七开发版界面截图（含深度成稿弹窗、文本结果、视觉结果、多图缩略图条等）；`ui-packaged/`、`ui-installed/` 为打包版/安装版截图。
- `docs/evidence/iter-7/e2e/`：`final-verify.log`、开发版七套日志（`test-e2e.log`、`test-e2e-ai.log`、`test-e2e-export.log`、`test-e2e-recording.log`、`test-e2e-review.log`、`test-e2e-organize.log`、`test-e2e-deep.log`）、`final-deep-e2e.log`、`final-export-e2e.log`、`export-sample.{html,md,pdf}`、`deep-e2e-result.json`、mock 服务 `mock-openai-server.mjs`；`packaged/` 与 `installed/` 各有六套日志；彩排日志 `rehearsal-installed.log`。
- `docs/evidence/iter-7/package/`：`package.log`、`package-summary.txt`（哈希与字节数汇总）；`docs/evidence/iter-7/rehearsal-installed/`：安装版彩排结果 JSON 与截图。
- 实现记录：`docs/iterations/iter-7-export-multi-image-ai-deep-draft.md`；安全口径：`docs/security-privacy.md` 与应用内“安全与隐私”页；复现命令见 README「开发与测试」。

## 17. 迭代八验证记录（内置 AI 服务、中转部署、AI Hub 与界面简化，2026-12-21）

> 说明：§17 记录 16:29 构建阶段的验证结果。当天 17:00 完成真实 DeepSeek 联调后，修复了截图观察请求格式与握手 token 预算两处问题并重新打包；最终构建的测试数量、安装包哈希与真实模型结果以 **§18** 为准。

### 17.1 本轮变更

- **内置 AI 配置（客户端不再要求用户配置 AI）**：新增 `src/shared/builtinAi.ts`、`electron.vite.config.ts` 构建期从 `.secrets/relay.json` 注入 `__WR_BUILTIN_AI__`（baseUrl/appToken/model/visionModel）。`aiSettingsService.ts` 重写为仅保存偏好（启用 AI、自动初稿、发送窗口标题、允许 AI 理解截图），不再保存或读取用户 API Key；旧用户密钥字段不再使用。`AiSettingsView` 增 `ready/serviceName/reason` 并保留旧派生字段兼容；IPC patch schema 严格限定四个布尔开关。
- **中转服务与部署**：新增 `deploy/relay/relay.py`（Python 3 标准库）、`windowrecipe-relay.service`、`nginx-windowrecipe-relay.conf`、`install-server.sh`、`README.md`；部署至阿里云香港 ECS `i-j6cdn0xhulyasz3ih6pl`（`47.86.230.101`，Ubuntu 22.04），对外 `https://47.86.230.101.sslip.io`，Let's Encrypt 证书自动签发/续期；Nginx 终止 TLS 并反代 `127.0.0.1:8787`。安全组入方向：HTTP 80、HTTPS 443、SSH 22、ICMP；删除默认 RDP 3389；sshd 设 `PermitRootLogin prohibit-password`、`PasswordAuthentication no`、`KbdInteractiveAuthentication no`。
- **AI 界面整合**：新增 `AiHubDialog.tsx`，编辑器顶部由 4 个 AI 按钮归并为 **AI 成稿**（深度成稿 / 快速草稿）与 **AI 检查整理**（检查问题 / 整理步骤）；原 `AiDeepDraftDialog`、`AiReviewDialog`、`AiOrganizeDialog` 仍作为子功能弹窗，就绪判断统一改为内置服务 `ready + enabled`；`SettingsPage` AI 分支重写为“内置 AI 服务”单卡（4 开关 + 测试内置服务 + 最近结果 + 运行记录）；编辑器右栏精简为敏感自查、教程信息与简介；“保留版本、预检并导出、确认本步”等主要动作保留。
- **新增单测**：`tests/unit/aiSettingsService.test.ts`（6 项，内置配置/偏好/测试连接/视觉开关/不可用原因）。

### 17.2 测试与验证

| 项目 | 结果 | 证据 |
| --- | --- | --- |
| `npm run verify`（typecheck / lint / unit / build / UIA） | 通过；**12 个测试文件、134 项单测通过** | `docs/evidence/iter-8/e2e/final-verify.log` |
| 主流程 E2E（`npm run test:e2e`） | **42 / 42** | `docs/evidence/iter-8/e2e/test-e2e.log` |
| 导出 E2E（`test:e2e:export`） | **45 / 45** | `test-e2e-export.log` |
| 录制增强 E2E（`test:e2e:recording`） | **35 / 35** | `test-e2e-recording.log` |
| AI 初稿 E2E（`test:e2e:ai`） | **25 / 25** | `test-e2e-ai.log` |
| AI 帮检查 E2E（`test:e2e:review`） | **34 / 34** | `test-e2e-review.log` |
| AI 整理/概览/安全页 E2E（`test:e2e:organize`） | **28 / 28** | `test-e2e-organize.log` |
| AI 深度成稿/多图/导出主题 E2E（`test:e2e:deep`） | **31 / 31** | `test-e2e-deep.log` |
| 安装版（静默覆盖安装后）复跑以上七套 E2E | **全部通过（42 / 45 / 35 / 25 / 34 / 28 / 31）** | `docs/evidence/iter-8/e2e/installed/` |
| 中转 unittest（`tests/relay/test_relay.py`） | **12 / 12**（进程内假上游） | `python -m unittest discover -s tests\relay -v` 输出见迭代八记录 |

说明：AI 相关 E2E 均通过环境变量 `WR_BUILTIN_AI_URL/TOKEN/MODEL/VISION_MODEL` 指向本地 mock 服务，验证内置配置、AI 成稿（快速草稿/深度成稿）/检查整理入口、视觉逐次授权、条件写回与失败回退、隐私文案等流程；不访问真实 DeepSeek 服务。

### 17.3 打包与安装

- 安装包：`release/WindowRecipe-1.0.0-x64-setup.exe`，**128,853,187 字节**，2026-12-21 16:29:27 生成（安全与隐私页定稿后的最终重建），SHA-256 `D88161DFB92ED8142868D6B36F8B4945B245B351CCD666693BE83C7A49B3FE2B`。
- `release/win-unpacked/WindowRecipe.exe` 与静默 `/S` 覆盖安装后的 `%LOCALAPPDATA%\Programs\WindowRecipe\WindowRecipe.exe` SHA-256 均为 `34B2C8018763FFF468698C37250E08CAAF064B06371AC3AF602B2B65C3AA90A9`；`UiaHelper.exe` 均为 `AE9F9C27E92AD77BABCB68EC3DF48BB3EE7F84DC1CAEB2D5FCF23CC56A4759F9`；版本 1.0.0.0。
- 内置配置审计：`app.asar` 主进程可检索到 `47.86.230.101.sslip.io` 与 appToken（仅主进程需要）；`out/renderer/assets/*.js` 未检索到 appToken；用户数据目录无模型 Key。

### 17.4 中转线上检查（按当前部署状态）

- `GET https://47.86.230.101.sslip.io/healthz` → `{"ok":true,"service":"windowrecipe-relay","version":"1.0.0","model":"deepseek-flash","configured":false,...}`。
- 携带 `.secrets/relay.json` 中 appToken 调用 `POST /v1/chat/completions` → HTTP **503**，`code: relay_not_configured`（服务器端 `/etc/windowrecipe-relay.env` 的 `DEEPSEEK_API_KEY` 尚未配置）；不带认证 → HTTP **401**。TLS 访问正常。
- **结论**：内置中转链路、鉴权、未配置降级与客户端回退模板已实测；真实 DeepSeek 文本/视觉请求与模型输出质量尚未验收，待用户提供 API Key 后写入服务器 env、重启 `windowrecipe-relay` 并复测（`/healthz` 应显示 `configured: true`）。客户端无需重新打包。

### 17.5 已知边界与未验证项

1. **真实模型**：文本/视觉 AI 全部使用本地 mock 验证；真实 DeepSeek Key 未配置，实际中文文案、JSON 遵循度、视觉理解效果、限流/故障表现待联调。
2. **人工验收**：作者本人 3 分钟演示视频、5 分钟口述彩排、最终作品说明文档/AI 使用说明定稿仍未完成；全新 Windows 测试账户/VM 验收仍未完成（本轮完成了本机安装版覆盖安装与七套安装版 E2E）。
3. **安全边界**：客户端内置 appToken 可被提取并在限流/并发/固定模型白名单内复用，本方案适合个人课程演示，不是多租户鉴权；SSH 22 暂对公网开放（仅密钥登录）；中转域名使用免费 `sslip.io`；截图里的敏感信息仍需人工检查/打码，无本地 OCR。
4. **服务器费用**：香港实例按量计费约 ¥0.167/小时，300 元额度约覆盖 1796 小时，余额/有效期到期后可能自付；请关注试用中心并及时释放/续费。
5. 安装包未签名（SmartScreen 可能提示）；`release/`、`_work/` 与 `.secrets/` 不入库；`deploy/relay/__pycache__` 与客户端每次 `npm run verify` 生成的缓存已清理/忽略。

### 17.6 证据索引

- `docs/evidence/iter-8/e2e/`：`final-verify.log`、开发版七套日志、`installed/` 安装版七套日志；`package/package-summary.txt` 记录最终哈希与安装版哈希。
- `docs/evidence/iter-8/ui/`：内置 AI 设置页、AI 成稿 Hub、深度成稿结果、编辑器简化布局等截图。
- `docs/evidence/iter-8/deployment/`：中转健康检查、未授权 401、未配置上游 503 的输出；`deploy/relay/README.md` 为部署与运维说明。
- 实现记录：`docs/iterations/iter-8-builtin-ai-relay-simplified-ui.md`；安全口径：`docs/security-privacy.md`（security-v2）与应用内“安全与隐私”页。

## 18. 真实 DeepSeek 联调、缺陷修复与最终构建（2026-12-21 傍晚）

### 18.1 真实模型验证（安装版应用）

- 服务端：将用户提供的 DeepSeek API Key 仅写入 ECS 的 `/etc/windowrecipe-relay.env` 并重启 `windowrecipe-relay`；线上 `GET https://47.86.230.101.sslip.io/healthz` 返回 `"configured": true`，固定模型 `deepseek-flash`（该账号可见模型含 `deepseek-flash`，不支持视觉专用 `deepseek-vl`；视觉请求由同一 `deepseek-flash` 处理）。Key 未写入客户端、仓库、日志或本证据目录。
- 验证对象：通过 `/S` 覆盖安装后的 `%LOCALAPPDATA%\Programs\WindowRecipe\WindowRecipe.exe`（不设置任何 AI 环境变量覆盖，使用构建期注入的中转配置）。
- 方法：本地脚本（`_work/real-ai-check.mjs`，临时工具不提交）经应用远程调试接口驱动真实安装版：先验证内置服务就绪与轻量握手；再通过录制 API 创建含 2 个纯文本手动步骤的新教程；执行“快速草稿”“深度成稿（整篇、未授权截图）”“深度成稿（仅当前步骤、开启截图理解并勾选本次授权）”。视觉测试在发送前把第 1 步图片文件替换为**合成示例画面**（2560×1600，不含真实桌面），发完再恢复原图。
- 结果：**25/25 断言通过**，详见 `docs/evidence/iter-8/real-ai/real-ai-result.json` 与 `real-ai-check.log`：

| 检查 | 实测结果 |
| --- | --- |
| 内置配置视图 | `ready=true`，`serviceName=WindowRecipe 内置 AI`，`baseUrl=https://47.86.230.101.sslip.io/v1`，`model=deepseek-flash`，`visionEnabled=false` |
| 轻量握手（测试内置服务） | 562 ms，`ok=true` |
| 真实快速草稿 | 3025 ms；任务 `completed`，2 步写回且来源为 `AI 初稿`；`ai_runs` 记录 `cover`/`draft` 完成，`succeeded=2` |
| 真实深度成稿（整篇、纯文本） | 2532 ms；返回 2 条标题/正文/提示建议；未发送截图；未应用前教程未被修改；写入 `deep_draft/completed` 运行记录 |
| 真实深度成稿（当前步骤 + 视觉） | 6968 ms；界面显示“视觉模型 deepseek-flash · 已发送 1 张截图”；返回 1 条建议；模型在建议中如实指出“截图显示的是 PowerShell 窗口，未展示助手界面”（合成画面本身为 PowerShell 示例图，说明截图确实被模型看到）；应用前教程未被修改；写入 `deep_draft/completed` 运行记录 |
| 全程页面错误 | 0 |

### 18.2 真实联调发现的问题与修复

1. **截图观察被上游拒绝**：`aiDeepDraft` 的 `observeImage` 与文本调用共用 `json:true`，请求带 `response_format={"type":"json_object"}`；对 `deepseek-flash` 带图片时上游返回错误（中转日志 `relay_upstream_bad_request`），界面表现为“第 1 步截图未能观察”且 `imagesSent=0`。修复：观察调用改为 `json:false`、`maxTokens:1200`、`temperature:0.1`、`timeoutMs:35000` 的普通文本请求，提示词要求先观察再给建议；新增 `tests/unit/aiDeepDraft.test.ts`（2 项）覆盖“带图观察不带 response_format、文本综合仍用 JSON”等契约。
2. **握手 token 预算过小**：`testConnection()` 与 `testVisionConnection()` 使用 `maxTokens:30`，带推理过程的 `deepseek-flash` 有时把最终 `{"ok":true}` 截断，导致连接测试偶发报“返回内容不符合预期”。修复：两个测试提高到 `maxTokens:1024`，文本握手超时由 10 s 提至 15 s；`aiSettingsService.test.ts` 增加断言确保握手 `maxTokens≥512`。
3. **设置页残留旧文案**：AI 助手页顶部仍写“Key 由主进程加密保存，界面不回显明文”。已改为“模型凭证只保存在服务端，客户端不持有厂商 Key”。

### 18.3 最终验证与产物

- `npm run verify`：typecheck、ESLint、Prettier、**13 个测试文件 / 136 项单测**、生产构建、UIA 编译全部通过。
- 最终安装包：`release/WindowRecipe-1.0.0-x64-setup.exe`，**128,853,108 字节**，2026-12-21 17:04:23，SHA-256 `331ADAEE360EB13353BDF9D268CF4A3A08CFFB8DAAC3714A5ED99E90FC3F16BB`。
- 最终 exe / UiaHelper：`release/win-unpacked/WindowRecipe.exe` 与静默 `/S` 覆盖安装后的主程序 SHA-256 均为 `F5A9B72CB8432699CDC5A21B99FFD259109657C9B670F43E910A2BCB453F19FA`；`UiaHelper.exe` 均为 `3391424FB8FFA0213F1A2354B91B7FB3C59A4316A82E2AEBAF1658674D8115FC`。
- 版本号 1.0.0.0；安装退出码 0；证据：`docs/evidence/iter-8/real-ai/`（`package-summary.txt`、`final-verify.log`、`final-package.log`、`real-ai-result.json`、`real-ai-check.log`、设置页截图 `real-00-ai-settings.png`、视觉成稿结果截图 `real-04-deep-vision.png`）。
- 测试范围说明：七套开发版/安装版 E2E（42/45/35/25/34/28/31）在 2026-12-21 16:29 构建上通过；之后仅修改深度成稿观察请求、握手 token 预算、设置页文案与对应单测，未再全套重跑七套 E2E；最终构建重跑了 `npm run verify`（136 单测）与安装版真实 DeepSeek 联调（25/25）。真实联调使用本地临时脚本与隔离数据目录，未改写用户默认数据目录。

### 18.4 已知边界与安全提醒

1. **真实模型覆盖范围有限**：真实联调覆盖 1 个账号、固定模型 `deepseek-flash`、文本与单张截图场景；未做真实供应商限流、高并发、长教程与大量图片压力测试，长文质量需作者人工抽检。
2. **凭据轮换**：用户曾在对话中发送临时 DeepSeek API Key，建议尽快在 DeepSeek 控制台轮换；轮换后仅需更新服务器 `/etc/windowrecipe-relay.env` 的 `DEEPSEEK_API_KEY` 并重启 `windowrecipe-relay`，客户端无需重新打包。
3. **调试截图清理**：前期定位视觉问题时曾通过中转发送过包含真实桌面的测试截图（未入库、未写入证据目录）；临时数据目录、调试脚本与含桌面的临时截图已清理。归档的只有设置页与使用合成截图的视觉结果界面；证据 JSON/日志中不含厂商 Key 或中转口令。
4. 其余边界沿用 §17.5（客户端共享 appToken、SSH 22 对公网开放、免费 sslip.io 域名与 ECS 按量计费/300 元额度约 1796 小时、安装包未签名、人工视频/口述彩排/最终作品文档未完成）。

## 19. 迭代九：更少点击的 AI 工作流、深度成稿 v2 与真实 A/B（2026-12-21 傍晚）

> 对应批准：用户 m10333 同意“AI 结果勾选后一次应用”“一键确认本步”“两阶段深度成稿”，并同意做一次 `deepseek-flash` 与 `deepseek-v4-pro` 的小规模对比。实现说明见 [迭代九记录](iterations/iter-9-adaptive-ai-workflow.md)。

### 19.1 改动概要

1. **深度成稿 v2**（`aiDeepDraft.ts`，`DEEP_DRAFT_PROMPT_VERSION='deep-draft-v2'`）：本地事实卡 →（可选）最多 8 步结构化截图观察（每步第一张结果图）→ AI 理解简报（目标、受众、前置条件、阶段划分、结构提醒、术语表）→ 每批最多 6 步撰写 → 程序检查空泛/重复/缺失/多余步骤并做一次定向修复。新增可选补充说明（≤500 字）。
2. **勾选后一次应用**：深度成稿与整理步骤的每条建议默认勾选，标题/简介也有复选框，提供全选/取消全选和单一“应用所选（N 项）”按钮；不再逐条弹 `window.confirm`。服务端新增 `ai.applyDeepDraft` 与 `ai.applyOrganizeBatch`，按修订号快照整批事务校验，任一项冲突/重叠则整批不写入；应用不调用 AI，旧版继续归档。
3. **一键确认本步**：`steps.confirmWithReview` 在**同一事务**内按当前截图是否存在有效马赛克自动取 `masked`（有遮挡）或 `none`（无遮挡），写入敏感结论并校验全部确认门禁后标记已确认；任一条件失败整体回滚。界面主按钮变为“确认本步（已打码）”或“确认本步（无敏感信息）”，确认成功后自动跳到下一步未确认的步骤；保留“重新自查（修改归类）”入口，`setSensitive` 改变已确认步骤归类时会退回 `edited`。

### 19.2 自动化测试结果

| 项目 | 结果 |
| --- | --- |
| `npm run verify` | 通过；typecheck、ESLint、Prettier、**14 个测试文件 / 146 项单测**、生产构建、UIA 编译 |
| 主流程 E2E | **43 项通过**（更新一键确认按钮断言） |
| AI 初稿 E2E | **25 项通过** |
| AI 帮检查 E2E | **34 项通过** |
| 整理/概览/安全 E2E | **35 项通过**（改为批量勾选 + 一次应用，无逐条弹窗） |
| 深度成稿 + 多图 E2E | **42 项通过**（默认全选、一次应用、不额外调用 AI、补充说明透传、视觉观察进入简报、失败不改教程、多图增删排序） |
| 导出与预检 E2E | **45 项通过** |
| 录制增强 E2E | **35 项通过**（桌面空闲时；测试依赖真实鼠标悬停 HUD，两次失败是用户同时移动鼠标/滚轮导致 HUD 被干扰并录入借来的滚动/点击步骤，非本次改动导致） |

说明：E2E 均在开发版上执行（安装版已在上一轮真实联调与打包验收中覆盖）；本轮来源改动由 verify 构建到 `out/` 后再运行 E2E。录制日志见 `docs/evidence/iter-9/e2e/e2e-recording.log`；其余日志同目录。

### 19.3 真实模型验证与 A/B（安装版 + 真实中转）

真实请求通过 `https://47.86.230.101.sslip.io` 与安装版 `%LOCALAPPDATA%\Programs\WindowRecipe\WindowRecipe.exe` 完成；服务器保持 `UPSTREAM_MODEL=deepseek-flash`，`MAX_OUTPUT_TOKENS=8192`，`/healthz` 为 `configured=true`。厂商 Key 只在服务器 env，未进入任何归档证据。

| 验证 | 结果 |
| --- | --- |
| 真实深度成稿 v2（8 步 Python 示例、纯文本） | **26,219 ms**，8 条建议；简报指出简介与步骤内容不符、缺少“进入项目目录”步骤、`exit` 退出的是 PowerShell 而不是只停用虚拟环境、固定版本号 `2.32.3` 应说明随环境变化等；正文具体可用 |
| 真实深度成稿 v2（单步 + 1 张合成示例截图，显式同意） | **15,298 ms**，`imagesSent=1`；结构化观察准确读出标题栏、`.venv` 提示符、命令与输出 `2.32.3` 等；建议围绕截图内容并含以 `(.venv)` 提示符为依据的排错提示 |
| A/B：同一 2 步纯文本教程 | `deepseek-flash` **11,007 ms**，输出更具体、含前置与结构提醒；`deepseek-v4-pro` **66,360 ms**（约 6 倍），更短更泛；且 v4-pro 在 8 步示例上出现返回空内容/不可用。结论：保持 `deepseek-flash` |

- A/B 的模型切换在服务器 `/etc/windowrecipe-relay.env` 完成并经 `/healthz` 确认；客户端响应 JSON 的 `model` 标签仍是内置的 `deepseek-flash`，属于预期。
- 真实 A/B 使用隔离的临时数据目录与录制 API 创建的纯文本教程；真实视觉回归只把步骤图片替换为合成示例 `_work/safe-vision-test.png`，未发送真实桌面截图。
- 证据：`docs/evidence/iter-9/real-ai/flash-8step.json/.log`、`vision-v2.json/.log`、`flash-short.json/.log`、`pro-short.json/.log`、`pro-8step-failed.log`、`package-summary.txt`。

### 19.4 真实测试暴露并修复的问题

1. **输出预算不足导致截断/空响应**：v2 首次真实运行出现 `AI_BAD_RESPONSE：AI 返回的 JSON 无法解析` 或 `AI 未返回可用的文本内容`；relay 日志显示上游 HTTP 成功，但带推理的模型消耗了过多输出预算。修复：撰写批次 `maxTokens` 4096→8192、简报 1600→2400；服务器 `MAX_OUTPUT_TOKENS=8192`。修复后真实 8 步与真实视觉回归通过，并完整重跑 verify 与受影响的 E2E。
2. **E2E 选择器/断言修正**：弹窗底部按钮属于 `Modal` footer（不在 `[data-testid="ai-deep-dialog"]` 内部），断言改为 `.modal-card`/页面级定位；折叠观察内容使用 `textContent()` 检查；整理批量按钮改为页面级 `[data-testid="ai-organize-apply-selected"]`。均为测试脚本修正。
3. 录制 E2E 的两次失败由运行期间真实鼠标输入干扰引起，最终桌面空闲时 35 项通过；未改动录制代码。

### 19.5 最终产物与证据

- 安装包：**128,859,085 字节**，2026-12-21 18:23:05，SHA-256 `FE3C4091EB3AB40AE9C57EDDA5F2339A291B8FFC2D3BA9DE4E8CD2B07EF87991`。
- 安装后 exe / `release/win-unpacked/WindowRecipe.exe`：SHA-256 `6E364E4A7F267E0BFA72EEE5369F3AA39CA2A5C3BB4300CB3F94F9D782CE62EE`；`UiaHelper.exe`：`B03127A8BA971ADB22CA2767B0C1DCE5BF97376343C33DD7F30775B9BDFAE6DD`。
- 最终构建补充：`SecurityPage` 文案与 `security-privacy.md` 同步更新（勾选批量应用、一键确认自动记录敏感自查、深度成稿 v2 简报）后，`npm run format`、`npm run verify`（146 项）与 `npm run test:e2e:organize`（35 项）复跑通过，并重新打包/安装；安装包为 18:23:05 构建的上述版本。在该最终安装版上重跑 `real-ai-check`：**25/25 断言通过**（握手 541 ms、快速草稿 3,031 ms、2 步文本深度成稿 10,719 ms、单步视觉深度成稿 31,555 ms 且发送 1 张合成截图），证据在 `docs/evidence/iter-9/real-ai/real-ai-check.log` 与 `real-ai-result.json`。
- 安装：`WindowRecipe-1.0.0-x64-setup.exe /S --updated` 退出码 0，安装版 exe 哈希与打包目录一致。
- 证据：`docs/evidence/iter-9/e2e/`（`verify.log`、`package.log`、七套 E2E 日志）、`docs/evidence/iter-9/ui/`（AI Hub、深度成稿 v2 文本/视觉、批量整理、一键确认 5 张界面截图）、`docs/evidence/iter-9/real-ai/`。

### 19.6 边界与注意

- 批量应用与一键确认仍只在用户明确点击时执行；生成阶段不修改教程。深度成稿 v2 的批次大小为 6 步，真实长教程（>8 步）与多图视觉场景尚未做大规模压力测试。
- 视觉能力继续受“AI 助手允许理解截图（默认关闭）+ 每次成稿显式勾选”的双重开关保护；视觉真实测试使用合成截图；截图观察与文案仍可能出现误读，应用前需人工核对。
- v4-pro 仅做了小规模 A/B，结论是暂不采用；模型可在服务器环境变量中切换，但客户端标签与打包版本未为 v4-pro 单独适配。
- 真实 API Key 曾出现在对话中，建议轮换；轮换后只需更新服务器 `/etc/windowrecipe-relay.env` 并重启 relay，不必重新打包客户端。
