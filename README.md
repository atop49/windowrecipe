# WindowRecipe

**桌面操作捕获与 AI 图文教程制作工具**（Windows 桌面应用）

WindowRecipe 把一次桌面操作（左/右键点击、输入段、拖拽、滚轮、按键段、窗口切换）捕获为带截图（含操作前/后双帧）的步骤草稿，用 OpenAI 兼容接口生成中文初稿（AI 不可用时保留本地模板），在应用内精修文字与图片、管理步骤状态，完成导出前确定性预检后导出 PDF / HTML / Markdown 图文教程。

> 当前进度（2026-12-17）：**迭代一（录制 / 教程库 / 性能与安装收尾）、迭代二（编辑器 + 图片标注 + 步骤状态机 + AI 初稿）、迭代三（导出前确定性预检 + PDF/HTML/Markdown 导出 + 降级确认 + 导出记录）、迭代四（录制采集增强 + 前后双帧 + 界面信息架构重构 + 深蓝黑/白新主题 + 覆盖安装验收）均已完成实现并通过自动化验证。** 公开仓库：<https://github.com/atop49/windowrecipe>（`main` 分支；附注标签 `iter-1-recording`、`iter-2-editor-ai`、`iter-3-qa-release`、`iter-4-recording-ui`）。
>
> 2026-12-18 图标更新：应用图标与托盘图标从旧版墨绿色底改为新品牌深蓝黑 `#131926` 渐变底 + 白色 W + 蓝紫色录制点（文件位于 `resources/icon.png`、`resources/tray.png`、`resources/tray@1.5x.png`，设计预览与校验见 `docs/evidence/iter-4/icon/`）。已重新执行 `npm run package` 并覆盖安装到本机；新安装包 SHA-256 `9A564FED372034844E4BFE6F9E52E71A707812F39314D99EA5E1C1F03BEEB8A5`（128,817,153 字节，2026-12-18 20:06:49）。本次只涉及图标资源、重新编译的 `UiaHelper.exe`（源码未变）与打包产物，应用源码未改动，因此未重跑功能测试；下面列出的功能验证数据来自 2026-12-17 功能构建。
>
> 迭代四验证结果：单测 **105 项**（7 个文件）、主 E2E **42 项断言**、AI E2E **25 项断言**、录制增强 E2E **35 项断言**（开发版 / 打包版 / 安装版均 35/35）、导出 E2E **41 项断言**（开发版 / 打包版 / 安装版均 41/41）、彩排 **42/42**（开发版 / 打包版 / 安装版）、`npm run verify` 通过；最终安装包（SHA-256 `9A564F…` 见[打包发布](#打包发布)）已**覆盖安装到本机旧安装版**，并在安装版上完成录制/导出 E2E 与彩排。真实用户数据未改写，v3→v4 迁移在副本上验证保留 4 个教程。**仍需作者本人完成**：3 分钟演示视频（脚本已备）、5 分钟人工口述彩排、最终作品说明文档与 AI 使用说明定稿；全新 Windows 测试账户/VM 验收、真实外部 AI 供应商验收仍未完成。详见 [测试报告 §13](docs/test-report.md) 与 [迭代四记录](docs/iterations/iter-4-recording-ui.md)。

![教程库首页（新侧栏与深蓝黑/白主题）](docs/evidence/iter-4/ui/02-library-loaded.png)

## 目录

- [已实现能力](#已实现能力迭代一至迭代四)
- [尚未实现与已知限制](#尚未实现与已知限制)
- [快速开始](#快速开始)
- [使用方式](#使用方式)
- [AI 配置、隐私与保护规则](#ai-配置隐私与保护规则)
- [技术架构](#技术架构)
- [开发与测试](#开发与测试)
- [打包发布](#打包发布)
- [课程对齐与交付状态](#课程对齐与交付状态)

## 已实现能力（迭代一至迭代四）

| 能力                                      | 说明                                                                                                                                                                                                                                                                                             |
| ----------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 导出前确定性预检                          | 导出对话框打开/切换格式/手动刷新时由主进程重新读库计算：缺截图或截图不可读、缺标题/描述、未确认、敏感自查未通过四类阻断；模板/回退/大图/AI 运行中作为警告或提示；每项可“定位步骤”；指纹绑定教程与截图，预检后变化返回 `EXP_PRECHECK_STALE` 拒绝按旧结果导出                                      |
| PDF / HTML / Markdown 导出与降级确认      | PDF 与 HTML 保留文字颜色、高亮、批注引用/内容和图片标注（马赛克不透明烘焙）；HTML 为无脚本/无外链的 CSP 自包含单文件；Markdown 列出降级项（颜色、高亮、批注锚点）需逐项确认，批注转写为文末文字，图片标注与马赛克仍烘焙进 PNG；三格式写入 `<用户数据目录>/exports/`，同名自动加后缀不覆盖        |
| 烘焙、导出记录与可靠性                    | 标注/文字/马赛克复用共享绘制逻辑经隐藏烘焙页输出 PNG；导出时服务端重新预检与校验降级确认；临时文件写完后原子改名，失败/取消清理半成品并落库 `export_jobs`（最近 50 条、可定位文件、可取消）；同一教程正在导出时拒绝重复发起；支持 PDF A4 分页与页码                                              |
| 富文本编辑（Tiptap 3 / ProseMirror JSON） | 步骤标题/正文、教程标题/简介可编辑；正文支持**加粗、文字颜色、背景高亮、批注锚点**、撤销/重做与纯文本粘贴；保存为受 zod 校验的 JSON，文本来源标记与修改回退规则统一在主进程执行                                                                                                                  |
| 批注                                      | 选中文字后填写批注，生成锚定 mark 并在正文下方显示 `[序号]` 批注条目，可删除；原文字被删改后批注失效，不强行恢复旧文字                                                                                                                                                                           |
| 图片标注（Konva）                         | 工具：选择、划线、箭头、矩形、文字、马赛克；5 种描边颜色、4 档线宽、4 档马赛克块大小；矩形/线段/文字可拖动与缩放（8 个手柄），形状可锁定（锁定后不可选中/移动/删除）、可删除；坐标以原图像素存储，150% DPI 屏幕下按画布缩放换算                                                                  |
| 马赛克与敏感自查                          | 马赛克以**不透明块**记录（仅当遮罩面积有效才计数）；每步独立敏感状态：未检查 / 无敏感信息 / 已打码；修改截图或标注后自动回到“未检查”                                                                                                                                                             |
| 步骤操作                                  | 拖拽或上移/下移排序；合并相邻两步（保留首步文本，后步截图与标注作为补充）；按正文光标位置拆分本步；删除本步与撤销最近一次删除；替换截图（长边≤4096，比例变化>5% 时清空标注）                                                                                                                     |
| 状态机与确认门禁                          | `ai_draft → edited → confirmed`；任何内容改动回退 `edited` 且 `revision+1`；确认前服务端校验标题/正文非空、截图存在可读、敏感状态为“无敏感信息”或有效“已打码”，并要求 `baseRevision` 匹配。确认不能绕过门禁；已确认步骤再编辑会自动退回“已编辑”                                                  |
| 自动保存与冲突处理                        | 编辑 600 ms 防抖自动保存、失焦立即保存、每 2 s 强制刷盘；串行请求；数据版本冲突时顶部显示冲突条，可选择“恢复服务器版本”或“保留我的副本重试”                                                                                                                                                      |
| 历史版本与回滚                            | 每次人工/AI/回退保存都会把旧版本归档到 `step_revisions`；历史抽屉可查看版本并回滚（只回滚标题/正文/来源，把当前版本归档为 rollback，不覆盖截图与标注）                                                                                                                                           |
| AI 初稿（OpenAI 兼容 Chat Completions）   | 在左侧“AI 助手”页面填写 Base URL、模型名与 API Key；录制结束后若已启用且开启自动生成，**编辑器立即以本地模板草稿打开**，AI 在后台按批（≤8 步/批、并发 2）生成中文标题与描述并写回；封面标题/简介也可由 AI 生成；失败、超时、鉴权、限流、非法 JSON、批内部分失败与取消都有确定行为                |
| 人工内容保护                              | AI 批量写回只作用于 `workflow_state=ai_draft`、`text_source∈{ai,template}`、仍为纯文本且未被人工修改的步骤；人工编辑过的步骤自动跳过并保留原文；教程标题/简介被人工改过后不会覆盖。唯一能替换人工内容的入口是显式“重新生成本步”，需二次确认，先把旧版本归档，失败/超时保留原文                   |
| 安全存储与运行记录                        | API Key 由主进程用 Electron `safeStorage` 加密后存储，界面/日志/运行记录不返回明文；`ai_runs` 记录每次任务类型、状态、步数统计、耗时与错误码，不保存 Key、原始提示词或正文；设置页“测试连接”和“清除 Key”可用                                                                                     |
| 录制采集增强（迭代四）                    | 详细模式：左键点击、输入段、快捷键，以及右键点击、拖拽、滚轮（同窗口同方向连续滚动合并为一步）、常用导航按键段（回车/Tab/Esc/方向键/PageUp/PageDown/Home/End/F 键等）、独立窗口切换；精简模式只保留核心点击/输入/快捷键。点击触发的窗口切换并入原操作，不重复成步；不采集鼠标移动/悬停和密码内容 |
| 操作前/后双帧截图（迭代四）               | 每次操作在发生瞬间预留操作前帧，界面稳定后取操作后帧（默认展示操作后）；编辑器截图区可切换“操作后/操作前”，操作前帧只读且不覆盖原图；可在开始录制页关闭前帧以节省磁盘；截图优先原生 GDI 捕获，失败回退 desktopCapturer                                                                           |
| 悬浮胶囊与自身点击过滤（迭代四）          | 录制时主窗隐藏，屏幕右上角出现约 176×40 的小胶囊：悬停展开“补一步/暂停/停止”，移出自动收起，可拖动并记忆位置；不抢目标应用焦点、启用防捕获保护；主窗与悬浮窗上的点击以及补一步/暂停/停止不会进入录制步骤，只有独立的窗口切换才生成 `window_switch` 步骤                                          |
| 界面与视觉（迭代四）                      | 侧栏固定入口：教程库 / 开始录制 / AI 助手 / 导出记录 / 回收站，底部设置；首页精简、开始录制页可选模式与是否保留前帧；导出记录为独立页面（定位文件/打开教程）；AI 从设置中拆出为独立模块；品牌色改为深蓝黑 `#131926` + 白色主调，辅助冷蓝/紫/琥珀/红/绿功能色，统一圆角与间距                     |
| 迭代一能力                                | 全局热键（开始/停止/暂停）、托盘、录制悬浮条、连点合并、输入段聚合、密码框不存原文、窗口切换上下文、手动补步、UIA/GDI 原生截图及回退、示例一键加载、回收站、打包与安装。详见 [迭代一记录](docs/iterations/iter-1.md)                                                                             |

## 尚未实现与已知限制

1. **导出行为与开发方案的差异（迭代三取舍）**：导出统一写入 `<用户数据目录>\exports\`（不弹另存为对话框、不覆盖已有成品，重名自动 `-2` 后缀）；PDF 由 Chromium 打印引擎生成，文字标注为烘焙位图；HTML 仅在 Chromium/Edge 验证；**Markdown 中马赛克与图片标注同样烘焙进 PNG、不降级也不阻断导出**，只有颜色/高亮/批注锚点需要逐项确认（与方案中“含有效马赛克阻断 Markdown”的表述不同，原因与影响见 [测试报告 §12.4](docs/test-report.md)）；旧导出无自动清理。
2. **真实外部 AI 供应商未验收**：自动化仅用本地 mock OpenAI 兼容服务验证协议与全部失败分支；没有向真实收费接口发过请求。用户需自行配置可用接口；不同模型对“严格 JSON / 中文短句”的遵循度可能不同，失败会回退本地模板。
3. **AI 批量重写只针对纯文本步骤**：内置的 2 个示例教程每步都带演示用格式/批注，因此对示例点击“生成 AI 初稿”可能提示“没有需要 AI 改写的步骤”（已确认/已人工编辑/带富文本标记的步骤会被跳过）。要体验 AI 改写，请先录制一段新操作（新录制草稿的步骤为纯文本本地模板；若开启自动生成，停止后会立即由 AI 写回），或使用“重新生成本步”（需确认，会把该步替换为纯文本 AI 稿并保留旧版本）。
4. **修改正文与修改标题的来源规则不同**：仅修改步骤标题不会把 `text_source` 改为“人工编辑”（它仍显示“本地模板/AI 初稿”），但 `workflow_state` 会变为“已编辑”，AI 同样不会再写回；修改正文（纯文本变化）才会置 `text_source=manual`。教程标题/简介人工修改后来源分别置为“人工编辑”。
5. **AI 重新生成会取消当前步的批注与格式**：旧版本归档后可回滚；AI 返回纯文本，不保留该步的 mark/comment；图片与标注不变。
6. **AI 只发文本、不发截图**：请求体包含步骤事件摘要、目标标签/快捷键摘要、输入摘要（密码永不保存，永远不是原文）、当前标题/描述，以及（仅当用户开启“向 AI 发送窗口标题”时）窗口标题；不上传截图、文件路径、其他教程内容或 Key。
7. **回滚只覆盖文字**：版本历史不包含截图/标注/敏感状态；永久删除（彻底删除）后无法从回收站或版本库恢复，只有软删除可撤销。
8. **无 AI 时无自动重试队列**：失败后保留当前内容与来源标记（`fallback`），需要用户点击“生成 AI 初稿”/“重新生成本步”手动重试；未实现后台定时重试。
9. **现代记事本/WinUI 输入读取、真实密码框遮罩、多显示器/不同缩放、长时录制、崩溃恢复**未验收；当前开发机为单屏 150% 缩放。
10. **只支持 Windows 10/11 x64**；安装包未签名，SmartScreen 可能提示；无自动更新；`npmRebuild:false`（升级 Electron 后须重新验证原生模块）。
11. **本机安装版状态**：2026-12-17 晚间已将迭代四最终包**覆盖安装**到本机旧安装版（`C:\Users\王骐\AppData\Local\Programs\WindowRecipe`），并在安装版 exe 上完成录制增强 E2E 35/35、导出 E2E 41/41、彩排 42/42；热键彩排因旧环境或用户实例可能占用默认热键而使用 `WR_REHEARSAL_ALT_HOTKEYS=1` 的备用热键。安装版验收使用隔离数据目录，**未用默认用户数据目录打开新版**；真实 `%APPDATA%\windowrecipe` 未被修改，v3→v4 迁移在副本上验证通过（4 个教程保留）。**迭代二/三未单独执行安装版干净默认数据目录验收**，迭代一曾执行 38/38（见测试报告 §10）。
12. **3 分钟演示视频与 5 分钟人工口述彩排仍待作者本人完成**；全新 Windows 测试账户/VM 未验收。脚本草稿位于 `docs/evidence/iter-3/demo-script-3min.md`、`docs/evidence/iter-1/rehearsal/5min-rehearsal-script.md`，不能替代真人出镜/签字记录。
13. **记录测试事故**：迭代一测试中曾误用用户已打开的记事本窗口作为靶机并结束了该进程；此后所有录制测试均使用自建隔离靶机与临时数据目录。详见迭代一记录 §4.5。
14. **导出未逐一验收的边界**：超大教程（>50 步 / 大体积图片）、低磁盘空间/断电、导出期间关闭整个应用、移动/删除既有导出文件后的定位失败提示（代码有处理但未逐一自动化）、系统默认打印机/物理打印均未验证；同一教程导出中再次发起会被拒绝（`VALIDATION_FAILED`），不同教程任务经队列顺序执行。
15. **录制采集边界（迭代四）**：不采集鼠标移动/悬停、中键/侧键、触摸/手写、输入法组词过程、远程桌面或读不到名称/值的自绘控件；OCR 辅助未纳入本轮。独立窗口切换依赖轮询与稳定停留（约 0.35 s 检测、0.5 s 停留），极短暂切换可能合并或忽略；持续动画界面的“操作后帧”只保证在约 1.2 s 上限内返回，不保证像素级稳定。时间阈值在 `src/shared/constants.ts`。第三方应用（Office/浏览器/IDE）的控件名可读性与描述质量需继续实机打磨，读不到名称时仍回落为“目标区域/控件”类通用描述。
16. **双帧与 HUD 的边界**：操作前帧每个操作最多多存一张截图，默认开启，可在开始录制页关闭；精简模式的“忽略导航键/滚轮”等行为由单测覆盖，E2E 只验证了偏好保存/恢复与详细模式实录。HUD 拖动通过 pointer 事件 + IPC 移动窗口实现（非聚焦透明窗口的 CSS 拖动区不可靠且会抢焦点），需按住胶囊左侧拖动点；全屏独占应用、远程桌面和多显示器下未验收。HUD 防捕获保护已启用并抽查未出现在截图中，不保证对所有第三方截图/录屏工具效果相同。
17. **迁移版本口径纠正**：`src/main/db/migrations.ts` 的最终迁移序列为 v1 初始表、v2 `step_confirmed_at`、v3 `export_jobs_cancelled`、v4 `actions_pointer_scroll_key`；之前部分草稿/摘要中的“迁移版本 3”“v4 重建 export_jobs”等说法与源码不一致，以源码与 [测试报告 §13.4](docs/test-report.md) 为准。真实用户数据仅在副本上完成迁移冒烟，首次在默认目录启动新版时应用会自动迁移。
18. **界面验收范围**：新主题与新导航在开发版隔离数据截图中检查、在 `win-unpacked`/安装版跑通 E2E；未做 1024 px 最小宽度及不同 DPI、多显示器不同缩放、超长教程标题/文案的逐像素走查；只提供浅色主界面 + 深色侧栏，未实现完整深色模式。

### 安全与隐私提示

- 录制会捕获当前显示器画面并保存在本机（详细模式且保留操作前帧时每次操作最多两张：操作前/操作后）；**不要录制你不想留存本机的敏感信息**。应用内的马赛克/划线等标注只修改教程数据，不会擦除本地原始截图。
- 仅在设置中启用 AI 且填写 Key 后才会发起网络请求。首次启用自动生成会对新录制草稿自动请求；也可手动点击“生成 AI 初稿”。Key 只保存在本机，由 Electron `safeStorage` 加密（若系统加密不可用则拒绝保存 Key，不会降级明文保存）。
- 设置页“数据与隐私”、AI 运行记录与实际请求体不包含截图与 Key。`%APPDATA%\windowrecipe` 下的原始截图仍在本机，请勿分享整个数据目录。
- `_work/` 是开发过程中的临时目录（mock AI、CDP 脚本、测试数据、日志），已在 `.gitignore` 忽略，不参与构建，可删除。

## 快速开始

### 环境要求

- Windows 10/11 x64
- Node.js 24.x、npm 11.x（开发时需要）
- .NET Framework 4.x（Windows 自带；用于 `scripts/build-uia-helper.ps1` 调用 `csc.exe` 编译 UIA 助手）
- 无需单独安装 Rust / Python / Visual Studio

> 在 DeepSeek Harness 的终端中运行 Node/Electron 前请执行 `$env:ELECTRON_RUN_AS_NODE = $null`，否则 Electron 可能按 Node 模式启动而看不到窗口。

### 方式 A：直接安装（推荐给评审/演示）

退出正在运行的旧版 WindowRecipe，运行 `release/WindowRecipe-1.0.0-x64-setup.exe`，按安装向导完成覆盖安装。安装包未签名，Windows SmartScreen 可能提示；选择“更多信息 → 仍要运行”。本开发机已经覆盖安装最终包，可直接打开开始菜单的 WindowRecipe 使用；在其他机器上请重新运行安装包。新包首次打开旧数据目录时会自动执行 v3→v4 迁移。

- 安装包：`release/WindowRecipe-1.0.0-x64-setup.exe`
- 免安装目录：`release/win-unpacked/WindowRecipe.exe`
- 安装包 SHA-256：`9A564FED372034844E4BFE6F9E52E71A707812F39314D99EA5E1C1F03BEEB8A5`（128,817,153 字节，2026-12-18 20:06:49 生成；新图标重建后已覆盖安装到本机，安装版图标与资源哈希已核对；功能验收以 2026-12-17 功能包为准）

### 方式 B：从源码运行

```powershell
cd D:\个人作品\windowrecipe
$env:ELECTRON_RUN_AS_NODE = $null
npm install
npm run build:uia      # 编译 resources/UiaHelper.exe（源码修改后需要）
npm run dev            # 开发模式启动
```

> `npm install` 可能提示 `electron-winstaller`、`uiohook-napi` 等安装脚本被忽略；本机环境使用已安装的预编译二进制并完成了构建与运行验证。若在新机器遇到 `better-sqlite3` 或 `uiohook-napi` 加载失败，请先确认 Node/Electron 版本与二进制 ABI 匹配，再执行 `npm run build:uia` 与 `npm run verify`。

### 推荐体验路径

1. 打开左侧“AI 助手”页面 → 填入可用的 OpenAI 兼容接口 Base URL、模型名、API Key → “保存设置” → “测试连接”。没有接口可跳过，直接用本地模板继续编辑。
2. 回到教程库，点击“开始录制”进入录制准备页（选择详细/精简模式与是否保留操作前帧），或直接按 `Ctrl+Alt+R`；在自建的测试窗口中点击、输入 `hello world`，详细模式下还可试右键、拖拽、滚动和 PageDown/回车等按键，再按 `Ctrl+Alt+S` 停止（也可展开右上角悬浮胶囊操作）。主窗口自动打开刚生成的教程；若已启用自动 AI 且保存了 Key，顶部会先显示 AI 运行横幅，完成后步骤与封面显示“AI 初稿”来源。
3. 选中一个步骤：选中正文文字试加粗/颜色/高亮/加批注；在截图上画箭头/矩形/马赛克/文字；把敏感自查改为“已打码”或“无敏感信息”；点“确认本步”。
4. 试“合并下一步”“拆分本步”“上移/下移”、历史版本回滚、“重新生成本步”。也可加载内置示例，体验富文本、批注、标注、版本与确认（示例步骤带格式，AI 批量初稿会跳过它们）。
5. 点击编辑器顶部“预检与导出”：先看阻断项与警告（未确认/敏感未检查会阻断，可点“定位步骤”）；全部步骤确认后依次试 PDF、HTML；再选 Markdown，勾选确认颜色/高亮/批注锚点的降级项后导出；从左侧“导出记录”页面或导出对话框查看历史并定位文件。导出文件默认保存在 `%APPDATA%\windowrecipe\exports\`。

## 使用方式

### 录制一次操作

1. 点击左侧“开始录制”选择采集模式（详细/精简）和是否保留操作前帧后开始，或按 `Ctrl+Alt+R`。主窗口自动隐藏，屏幕右上角出现收起的小胶囊；鼠标移入展开“补一步 / 暂停 / 停止”，移出自动收起，也可按住左侧拖动点移动位置（会记住）。
2. 在目标应用中正常操作（以详细模式为例）：
   - 同一区域 1.2 s 内的连续点击合并为一条“点击 N 次”；
   - 键盘输入按输入段合并，1.5 s 空闲后收口；密码框内容不保存；
   - 右键点击、拖拽（按住左键移动超过阈值后松开）、滚轮（同窗口同方向连续滚动合并成一步）各自成步；回车/Tab/Esc/方向键/PageUp/PageDown/Home/End/F 键等单独按键按段合并成一步；
   - 切换前台窗口：真正独立（停留约 0.5 s）的切换生成“切换到「应用/窗口标题」”步骤；由点击/输入触发的切窗并入原操作上下文；WindowRecipe 自己的悬浮窗/主窗不会成为录制对象；
   - 每次操作立即预留操作前帧，界面稳定后取操作后帧（编辑器可切换查看）；精简模式只保留点击、输入段、快捷键与手动补步。
3. 按 `Ctrl+Alt+S` 停止（或展开胶囊点“停止”）；录制中可按 `Ctrl+Alt+P` 暂停/继续；也可在展开的胶囊点“补一步”手动补充步骤——对胶囊的补一步/暂停/停止点击不会额外生成点击或窗口切换步骤。
4. 停止后主窗口恢复并自动打开刚生成的草稿教程（本地模板已生成，AI 是否运行取决于设置）。

### 快捷键

- `Control+Alt+R` 开始录制；`Control+Alt+S` 停止录制；`Control+Alt+P` 暂停 / 继续
- 左侧“设置”页面可修改；修改后立即注册，若已被其他程序占用，旧快捷键保持不变并提示；可“恢复默认”或“重试注册”。

### 教程库与回收站

- **侧栏**：教程库、开始录制、AI 助手、导出记录、回收站，底部设置；录制中“开始录制”显示录制标记。
- **教程库**：页首直接提供“开始录制”“加载示例”和 AI 状态入口；搜索、按“全部/草稿/已导出”筛选、打开教程、重命名。
- **开始录制**：选择详细/精简模式与是否保留操作前帧并开始，显示快捷键与采集/隐私说明。
- **AI 助手**：独立的接口、模型、Key（只写不回显）、开关、测试连接与运行记录页面。
- **导出记录**：全部教程最近 50 次导出的独立列表，可按行定位文件或打开对应教程。
- **回收站**：移入回收站的教程可恢复；点击“彻底删除”后须输入 `彻底删除` 才能永久删除记录与截图。
- **示例未修改复用**：再次加载示例时，若示例从未被修改则复用已有副本；修改过后再次加载会生成新副本。

### 编辑器

- **顶部**：教程标题（点击即可改写）、自动保存状态、标题/简介来源、“生成 AI 初稿”/“取消任务”、“历史版本”、“确认本步”。
- **步骤栏**：拖拽调整顺序（也支持上移/下移）；键盘操作可聚焦步骤按钮，用按钮完成排序与结构操作；合并、拆分、删除与撤销删除。
- **文字说明**：工具栏支持加粗、7 种颜色、8 种高亮色与“添加批注”；只接受纯文本粘贴；每次修改都会排队保存。
- **截图与标注**：截图区可在“操作后 / 操作前”之间切换（操作前帧只读、不覆盖原图）；在图片上直接点选/拖动/缩放形状；马赛克块不透明度 100%；锁定形状后不可误拖动；选中后可用“删除标注”移除。
- **右侧检查栏**：工作流状态、修订号、来源（本地模板/AI 初稿/人工编辑/AI 应用/回退）、敏感自查、确认门禁说明；下方可编辑教程简介并保存。
- **历史版本**：列出该步骤的归档版本，支持回滚标题/正文（当前版本归档为 rollback）。
- **重新生成本步**：需二次确认；成功返回纯文本 AI 稿，并保留旧版本可回滚。
- **冲突处理**：若其它窗口/任务更新了同一步骤，保存失败并在顶部显示冲突条；可选恢复服务器版本或保留自己的副本重试。

### 导出前预检与导出（迭代三）

- **入口**：编辑器顶部“预检与导出”打开对话框。打开、切换格式或点“重新预检”时由主进程重新读库计算，不信任页面缓存；若有未保存修改，先等待保存完成，保存冲突或保存失败时不能导出。
- **阻断项**（任一命中即禁止导出；列表中可“定位步骤”）：教程不存在或已删除、没有任何步骤或步骤序号异常；某步标题或正文为空；截图缺失、无法读取/解码或损坏；某步未确认；敏感状态为“未检查”，“已打码”却没有有效遮挡，或声明“无敏感信息”但仍有遮挡。
- **警告/提示**（不阻断）：仍为本地模板描述、AI 生成曾失败而保留模板、截图过大（长边>4096 或像素>2500 万）可能较慢、有 AI 任务仍在运行（导出使用当前已保存内容）。
- **指纹过期**：预检通过后如果教程文字、标注、确认状态或截图发生变化，开始导出时主进程重新预检并比对指纹，不一致返回 `EXP_PRECHECK_STALE`，要求重新预检后再导出。
- **PDF**：Chromium 打印引擎，A4 分页（每个步骤尽量整块分页避免截断），带标题页眉与“第 N / M 页”页脚；保留文字加粗/颜色/高亮、批注上标与文末批注框，图片标注与马赛克已烘焙；文字标注是位图的一部分。
- **HTML**：单文件自包含，CSS 内联、截图以 base64 PNG 内嵌、无脚本、无外链，带 CSP `default-src 'none'; img-src data:; style-src 'unsafe-inline'`；保留颜色/高亮/批注并显示批注列表；适合离线阅读和归档，体积会随截图增大（示例约 1.63 MB）。
- **Markdown**：导出前必须逐项确认降级项（或“全部确认”）：文字颜色、背景高亮、批注锚点会降级，批注同时转写为文末引用文字；图片标注与马赛克仍烘焙进 PNG；未确认时“开始导出 Markdown”保持禁用。产物为 `.md` 加同名 `.assets/` 目录（`step-01.png` 等）。
- **输出文件**：默认目录 `<用户数据目录>\exports\`；文件名 `{安全化的教程标题}-{yyyyMMdd-HHmm}`，非法字符替换、过长截断、Windows 保留名兜底“未命名教程”；同名自动加 `-2`、`-3` 后缀，**不覆盖旧产物**。
- **进度与记录**：导出在后台执行，对话框显示进度、支持“取消导出”；完成后显示文件大小与警告数，可点“定位文件”在资源管理器中选中；历史列表最多 50 条并包含失败/取消记录；同一教程正在导出时再次发起会被拒绝（`VALIDATION_FAILED`）。
- **失败处理**：烘焙/渲染/写入失败、磁盘不足或取消时清理临时文件与半成品并写入 `export_jobs` 错误码（如 `EXP_BAKE_TIMEOUT`、`EXP_BAKE_FAILED`、`EXP_RENDER_FAILED`、`EXP_WRITE_FAILED`、`EXP_NO_SPACE`、`EXP_CANCELLED`）；成功不会修改步骤 revision、确认状态或来源，仅在教程上记录 `last_export_at`。

### 数据位置

默认在 `%APPDATA%\windowrecipe`（例如 `C:\Users\<用户名>\AppData\Roaming\windowrecipe`），设置页会显示实际路径。可用环境变量 `WR_USER_DATA_DIR` 覆盖（测试用）。

- `windowrecipe.db`：SQLite 数据库（迁移版本 4；`export_jobs` 状态含 `pending/running/completed/failed/cancelled`；步骤动作类型含 `right_click/drag/scroll/key` 等）
- `assets/tutorials/<tutorialId>/<uuid>.png`：原始截图与操作前帧（操作前帧路径记在步骤的 `context_json` 中，不替换操作后帧）
- `assets/baked/<jobId>/`：导出时烘焙中间图（随任务结束清理）
- `exports/`：导出的 PDF / HTML / Markdown 成品（`.md` 附带 `.assets/` 目录；不自动清理）
- `samples/`：加载后的示例资源
- `logs/`：主进程日志
- `backups/`：数据库备份

## AI 配置、隐私与保护规则

### 配置项（左侧“AI 助手”页面）

- **启用 AI 助手**：关闭后不发起任何 AI 请求，教程仍可人工编辑与确认。
- **录制结束后自动生成 AI 初稿**：停止录制后编辑器先打开本地模板；若已启用且保存了 Key，则后台自动启动 AI 任务。
- **向 AI 发送窗口标题**：默认关闭；开启后请求可能包含窗口标题（含文档名/路径等），请自行评估隐私。
- **API Key**：只写不读；保存后输入框清空；页面只显示“已保存（加密）”。清除 Key 需二次确认。
- 首次使用或修改模型/接口后建议点“测试连接”；失败不会影响既有配置。

### 降级与保护行为（已由 AI E2E 验证）

- 每个步骤先由本地规则生成中文模板；AI 只是在这些草稿之上改写**标题与描述**，不会改截图、标注、结构或人工内容。
- 批量 AI 请求按批（默认每批最多 8 步、并发 2、单请求 20 s 超时、最多 2 次重试、批次预算 75 s）执行；非法输出会尝试一次修复，仍失败则该批回退本地模板并记录 `ai_runs`。
- 失败的步骤保持模板标题/描述，`ai_state` 变为 `fallback`；界面显示“本地模板/AI 回退”，不会把失败结果伪装成 AI 输出。
- 运行中若用户人工编辑了某步（标题/正文/标注等）或确认了它，AI 返回时会跳过该步并保留人工版本；未编辑步骤仍正常应用。
- 全部 AI 失败或任务被取消时不生成 AI 封面，教程标题/简介保持本地模板；部分成功时只改未被人工修改的封面字段。
- 人工操作与 AI 写回在同一 SQLite 事务中串行执行，AI 写回带 `baseRevision` 条件；冲突时返回冲突而不覆盖。
- AI 运行记录记录任务类型（`draft`/`cover`/`regenerate`）、状态（`running`/`succeeded`/`partial`/`fallback`/`failed`/`cancelled`）、请求/成功/跳过/回退步数、耗时与错误码；不存 Key、提示词原文或正文。

## 技术架构

```text
┌──────────────────────── 渲染层 Renderer（React 19 + TypeScript）────────────────────────┐
│  App.tsx（深蓝黑侧栏：教程库/开始录制/AI 助手/导出记录/回收站/设置）                      │
│  LibraryPage（教程库）   StartRecordingPage（采集模式/前帧开关/开始）   ExportsPage        │
│  EditorPage（步骤/富文本/标注/敏感自查/版本/确认/AI 横幅/前后帧切换/预检导出）            │
│    ├─ RichTextEditor（Tiptap 3：加粗/颜色/高亮/批注）                                     │
│    ├─ AnnotationEditor（Konva：划线/箭头/矩形/文字/马赛克/锁定）                         │
│    ├─ ExportDialog（预检/导出进度/降级确认/记录）   BakePage（#/bake 离屏烘焙）            │
│    └─ RecordingHud（#/hud，右上角可收起胶囊，悬停展开、可拖动）                            │
│  SettingsPage（mode=settings 快捷键/设置；mode=ai 为 AI 助手）   theme.css（新主题）       │
└───────────────────────────────▲─────────────────────────────────────────────────────────┘
                                │ preload contextBridge：window.windowRecipe 白名单 API
┌───────────────────────────────┴─────────────────────────────────────────────────────────┐
│ 主进程 Main（Electron 43 / Node）                                                       │
│  index.ts（窗口/托盘/HUD 定位与拖动/单实例/CSP/资产协议/自动 AI 任务调度/迁移 v4）         │
│  ipc.ts（zod 校验的统一 IPC 契约）                                                       │
│  recording/controller.ts（详细/精简采集、连点/滚轮/按键段合并、拖拽、独立切窗、             │
│                            前后双帧与稳定探测、自有窗口点击过滤、模板）                    │
│  recording/systemAdapter.ts / uiaClient.ts / windowsAdapter.ts / keys.ts / perf.ts         │
│  services/tutorialService.ts · stepService.ts（状态机/门禁/排序合并拆分/版本/换图）       │
│  services/ai/aiClient.ts · aiDraftService.ts · aiRunRepository.ts · aiPrompts.ts · safeKey.ts │
│  services/export/：precheckService.ts · exportService.ts · electronExportRuntime.ts · png.ts│
│  db/connection.ts · migrations.ts（v4）· repositories（SQLite WAL，7 张表含 export_jobs） │
└───────────────────────────────▲─────────────────────────────────────────────────────────┘
                                │ child_process 命名管道（UIA 只读查询 / 原生 GDI 截屏 / 输入读取）
                      resources/UiaHelper.exe（C# .NET Framework，UIAutomationClient + GDI）
                                │ HTTPS（仅用户启用 AI 且调用模型时）
                      OpenAI 兼容 Chat Completions 接口
```

### 目录结构

```text
windowrecipe/
├─ src/
│  ├─ main/
│  │  ├─ db/                 SQLite 连接、迁移（v1–v4）、仓储（tutorial/step/aiRun/settings/exportJob…）
│  │  ├─ recording/          控制器、系统适配器、UIA 客户端、窗口适配器、性能采样
│  │  └─ services/           教程/步骤/示例/热键/设置；ai/ 为 AI 子系统；export/ 为预检、导出任务、烘焙与 PDF 运行时
│  ├─ preload/              windowRecipe API 注入
│  ├─ renderer/             React 页面与组件（App、LibraryPage、StartRecordingPage、ExportsPage、EditorPage、ExportDialog、BakePage、RichTextEditor、AnnotationEditor、RecordingHud、SettingsPage、theme.css…）
│  └─ shared/               契约、常数、错误、zod schema、规则（stateMachine、richTextOps、precheck、exportRender、render 等）
├─ resources/               UiaHelper.cs/exe、图标、示例图片与示例数据
├─ scripts/                 build-uia-helper.ps1、build-samples.mjs
├─ tests/
│  ├─ unit/                 Vitest 单元测试（7 个文件，105 项；recording 28 项，覆盖新采集规则）
│  ├─ e2e/                  主 E2E（run-e2e.mjs，42 项）、AI E2E（run-e2e-ai.mjs，25 项）、导出 E2E（run-e2e-export.mjs，41 项）、录制增强 E2E（run-e2e-recording.mjs，35 项；fixtures/recording-v2-target、tools/OsInput.cs）
│  ├─ perf/                 点击→落盘与钩子耗时基准（run-perf.mjs、InputInjector.cs）
│  ├─ rehearsal/m1.mjs      现场彩排与安装版彩排（迭代四 42 项断言；支持备用热键、打包版/安装版 exe、证据目录）
│  ├─ perf-artifacts/       性能基准输出与 InputInjector.exe
│  └─ e2e-artifacts/        E2E 最近一次输出（截图、last-run.json、ai-last-run.json、export-last-run.json）
├─ docs/
│  ├─ iterations/iter-1.md  迭代一记录（含 §9 收尾补测）
│  ├─ iterations/iter-2.md  迭代二记录（范围、实现、验证、遗留、证据索引）
│  ├─ iterations/iter-3.md  迭代三记录（预检/导出实现、取舍、验证、证据索引）
│  ├─ iterations/iter-4-recording-ui.md  迭代四记录（采集增强、双帧、界面重构、验证、证据）
│  ├─ test-report.md        测试报告（迭代一 §1–§10；迭代二 §11；迭代三 §12；迭代四 §13）
│  └─ evidence/iter-1/、iter-2/、iter-3/、iter-4/  截图、样例导出、请求记录、彩排与 E2E 结果
├─ electron-builder.yml     打包配置（NSIS + 免安装目录）
├─ electron.vite.config.ts  三进程构建配置
├─ eslint.config.mjs、.prettierrc.json、tsconfig*.json
└─ package.json
```

### 关键版本

Electron 43.10.0 · React 19.3 · TypeScript 5.9 · electron-vite 6.0 · better-sqlite3 13.2 · uiohook-napi 1.5.5 · zod 4.6 · Vitest 5.1 · Playwright 1.66 · electron-builder 26.18 · Tiptap 3.35.2 · Konva 10.14 · react-konva 19.3.2。

## 开发与测试

所有命令在 `windowrecipe/` 目录下执行；如终端里 `Electron` 以 Node 模式运行，先执行 `$env:ELECTRON_RUN_AS_NODE = $null`。

| 命令                              | 作用                                                                                                                                                                                                        |
| --------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `npm run dev`                     | 启动 electron-vite 开发模式（主窗 + 录制悬浮胶囊）                                                                                                                                                          |
| `npm run typecheck`               | `tsc --noEmit` 检查主进程与渲染层两套 tsconfig                                                                                                                                                              |
| `npm run lint`                    | ESLint（TypeScript、React Hooks、依赖边界规则）                                                                                                                                                             |
| `npm run format` / `format:check` | Prettier 格式化 / 只检查不改写                                                                                                                                                                              |
| `npm test`                        | Vitest 单元测试（7 个文件，105 项）                                                                                                                                                                         |
| `npm run test:e2e`                | 主 E2E（Playwright + Electron，42 项断言；需先 `npm run build` 且 `UiaHelper.exe` 已编译）                                                                                                                  |
| `npm run test:e2e:ai`             | AI E2E（隔离数据目录 + 本地 mock OpenAI 服务，25 项断言；可设 `WR_E2E_EXE` 指向打包版 exe、`WR_E2E_OUT` 指定证据输出目录）                                                                                  |
| `npm run test:e2e:export`         | 导出 E2E（隔离数据目录 + 本地 mock；阻断/确认→PDF/HTML/Markdown 导出→导出记录页→指纹过期等 41 项断言；同样支持 `WR_E2E_EXE`、`WR_E2E_OUT`、`WR_E2E_PORT`）                                                  |
| `npm run test:e2e:recording`      | 录制增强 E2E（隔离数据目录 + 本地记录靶机 + 原生输入注入；HUD 收起/展开/不抢焦点/补步过滤/自身点击不录/双帧/右键/拖拽/滚动/按键/切窗/精简偏好等 35 项断言；支持 `WR_E2E_EXE`、`WR_E2E_OUT`、`WR_E2E_PORT`） |
| `npm run perf`                    | 点击→落盘延迟与钩子耗时基准（Playwright + 真实系统输入；产物在 `tests/perf-artifacts/`）                                                                                                                    |
| `npm run test:rehearsal`          | 现场彩排（打包版；`WR_REHEARSAL_ALT_HOTKEYS=1` 使用备用热键，`WR_REHEARSAL_EXE`、`WR_REHEARSAL_USE_DEFAULT_DATA`、`WR_REHEARSAL_EVID`、`WR_REHEARSAL_PORT` 可覆盖）                                         |
| `npm run verify`                  | typecheck + lint + 单测 + 构建（`build` 内会重新编译 UIA 助手）                                                                                                                                             |
| `npm run build:uia`               | 用 `csc.exe` 编译 `resources/UiaHelper.exe`                                                                                                                                                                 |
| `npm run build`                   | electron-vite 生产构建到 `out/`                                                                                                                                                                             |
| `npm run package`                 | 构建 + 编译 UIA 助手 + electron-builder NSIS 安装包（`release/`）                                                                                                                                           |
| `npm run package:dir`             | 仅生成免安装目录 `release/win-unpacked/`                                                                                                                                                                    |

### 已执行的验证结果（2026-12-17，迭代四最终）

- `npm run verify`：通过（format:check、typecheck、lint、**105 项单测 / 7 个文件**、生产构建、UIA 助手编译）
- 单测：**105 项通过**（shared 19、iteration2 规则 17、aiClient 11、db 7、recording 28、export 规则 15、export 服务 8）
- `npm run test:e2e`：**42 项断言通过**（主流程在迭代四侧栏/新首页下复跑；0 页面错误）
- `npm run test:e2e:ai`：**25 项断言通过**（AI 设置/连接测试、失败回退→手工重试、运行中人工编辑不被覆盖、取消任务；0 页面错误）
- `npm run test:e2e:recording`：开发版 **35/35**、打包版 **35/35**、安装版 **35/35** 通过；证据/日志在 `docs/evidence/iter-4/logs/`，截图产物在 `tests/e2e-artifacts/recording-v2/`（含真实桌面，不入库）
- `npm run test:e2e:export`：开发版 **41/41**、打包版 **41/41**、安装版 **41/41** 通过；含独立“导出记录”页面验收；日志在 `docs/evidence/iter-4/logs/`，界面截图在 `docs/evidence/iter-4/exports/`
- 彩排（`npm run test:rehearsal`，新 HUD 胶囊交互）：开发版 **42/42**（34,594 ms；热键 31/22/27/51 ms；内存均值 604.2 MB；CPU 整机折算约 0.8%；空闲 697.3 MB）、打包版 **42/42**（33,252 ms；38/29/38/42 ms；622.6 MB；约 0.2%；693.8 MB）、安装版 **42/42**（31,897 ms；34/23/25/36 ms；621.6 MB；约 0.9%；687 MB）；打包版/安装版结果 JSON 在 `docs/evidence/iter-4/rehearsal/`
- 迁移验证：使用真实用户数据副本（默认数据目录未改写）以安装版启动，`tutorials.ok=true` 且 **4 个教程保留**，SQLite `user_version=4`，`steps` DDL 含 `right_click`；记录见 `docs/evidence/iter-4/migration-check.txt`
- 导出实测（迭代三样本保留在 `docs/evidence/iter-3/examples/`）：PDF 973,481 B / 8 页、HTML 1,634,452 B（自包含无脚本）、Markdown 1,916 B + 8 张烘焙 PNG；迭代四导出 E2E 重新验收 PDF/HTML/Markdown 与记录页
- `npm run package`：通过；安装包 `release/WindowRecipe-1.0.0-x64-setup.exe`，**128,817,153 字节**，2026-12-18 20:06:49，SHA-256 `9A564FED372034844E4BFE6F9E52E71A707812F39314D99EA5E1C1F03BEEB8A5`；2026-12-17 功能包已覆盖安装并完成安装版 E2E/彩排验收；2026-12-18 图标更新后重新打包并再次覆盖安装（仅图标/资源与重新编译的 UiaHelper 变化，源码未变，未重跑功能 E2E）
- 迭代一保留记录：点击→落盘 P95 **414.03 ms**（gdigrab 原生路径；旧 desktopCapturer 路径 875.67 ms）、钩子回调内 P99 0.03/0.28 ms；迭代四新增在钩子内收集操作前帧，但性能基准脚本未重跑，详见 [docs/test-report.md](docs/test-report.md) §10–§13、[迭代二记录](docs/iterations/iter-2.md)、[迭代三记录](docs/iterations/iter-3.md) 与 [迭代四记录](docs/iterations/iter-4-recording-ui.md)
- 公开仓库：<https://github.com/atop49/windowrecipe>（`main` 分支；附注标签 `iter-1-recording`、`iter-2-editor-ai`、`iter-3-qa-release`、`iter-4-recording-ui`）

### 未完成 / 边界

- 本人 3 分钟演示视频与 5 分钟口述彩排仍待作者完成；全新 Windows 测试账户/VM 验收未做；多显示器、真实密码框、长时稳定性、崩溃恢复、真实外部 AI 供应商、超大导出/磁盘不足等边界未验收；迭代四的录制采集/HUD 详细边界见上方限制 #15–#18 与测试报告 §13；不掩盖这些缺口，完成度对照以本清单与测试报告为准。

## 打包发布

```powershell
$env:ELECTRON_RUN_AS_NODE = $null
npm run verify
npm run package
```

- 打包配置在 `electron-builder.yml`：`appId=dev.windowrecipe.app`、`productName=WindowRecipe`、`artifactName=WindowRecipe-${version}-${arch}-setup.${ext}`；NSIS 为每用户安装（`perMachine: false`，可自选目录），中文安装向导。
- `electronDist: node_modules/electron/dist`：直接复用 `npm install` 已安装的 Electron 运行时，打包阶段不再联网下载 Electron 压缩包；`extraResources` 打包 `UiaHelper.exe`、图标和示例资源。
- 版本号在 `package.json`（当前 1.0.0）。安装包未签名，公开分发前请自行签名并做好 SmartScreen 提示说明。
- 不执行原生模块源码重建（`npmRebuild: false`），以减少缺少 VS 工具链时的构建失败；代价是升级 Electron 后必须预先验证 `better-sqlite3`、`uiohook-napi` 是否有匹配 ABI 的预编译包。
- 当前安装包：`release/WindowRecipe-1.0.0-x64-setup.exe`（迭代四构建 + 2026-12-18 图标更新重建，128,817,153 字节，2026-12-18 20:06:49，SHA-256 见上）。`release/` 被 `.gitignore` 忽略，不会随 GitHub 仓库上传；本机已覆盖安装该最终包，安装版 exe 与仓库构建的 `UiaHelper.exe` 哈希一致（`24C3D7…2036`）；2026-12-17 功能包在安装版上通过录制增强 E2E 35/35、导出 E2E 41/41、彩排 42/42。2026-12-18 图标更新重建后已覆盖安装，安装版 exe、新图标/托盘资源与 UiaHelper 哈希均与打包版一致，并从安装版 exe 提取确认新图标；未重跑功能 E2E。真实默认数据目录未改写，v4 迁移仅在副本上验证。

## 数据与隐私

- 所有教程、截图与 AI 配置默认只保存在本机用户数据目录；未启用 AI 时不访问网络。启用 AI 后仅主进程向用户配置的 Base URL 发出 HTTPS 请求（本地回环 HTTP 仅用于测试）。
- API Key 经 `safeStorage` 加密后存于设置表，渲染层、日志、AI 运行记录不含明文；Key 输入框只写不读。
- 密码框不保存字符，输入段摘要上限 200 字；不保存全量按键日志。
- 测试使用临时 `WR_USER_DATA_DIR`，不污染日常数据。录制测试请使用自建/可丢弃的窗口；不要用用户已打开的应用作为“靶机”。
- 软删除（回收站）保留记录与截图，恢复可还原；彻底删除会删除记录与对应图片文件（`safeDeleteFile` 仅允许删除数据目录内资产路径）。
- 导出文件默认写入 `<用户数据目录>\exports\`，只包含烘焙后的截图与文本（不含原始截图文件）；导出物未加密，请自行妥善保管和分享；**未烘焙打码的敏感信息仍会出现在导出物中**，导出前预检只能检查声明状态与有效遮挡，不能替你判断截图中是否还有遗漏的敏感内容。

## 课程对齐与交付状态

| 课程要求                                                       | 当前状态（迭代四，2026-12-17）                                                                                                                                                                                                                                                                                                                                                           |
| -------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Windows 桌面应用、界面有设计感                                 | 已有可安装 Windows 桌面应用；新侧栏六入口（教程库/开始录制/AI 助手/导出记录/回收站/设置）、白底+深蓝黑 `#131926` 侧栏主题、三栏编辑器（Tiptap 富文本、Konva 标注、检查栏）、预检/导出对话框、右上角可收起悬浮胶囊；证据截图见 `docs/evidence/iter-4/ui/` 与 `docs/evidence/iter-4/exports/`                                                                                              |
| 全局快捷键录制 + 托盘常驻                                      | 已实现并实测（迭代一合成热键彩排；迭代四开发版/打包版/安装版彩排均 42/42，使用备用热键因已运行实例占用默认热键）                                                                                                                                                                                                                                                                         |
| 点击触发截图、快速连点合并                                     | 已实现；详细模式另支持右键、拖拽、滚轮合并、导航按键段、独立窗口切换与操作前/后双帧；控制器/单测/录制增强 E2E 35 项覆盖                                                                                                                                                                                                                                                                  |
| AI 核心初稿 / 模板回退                                         | 已实现（迭代二）：OpenAI 兼容接口、Key 加密、后台批处理、失败/超时/非法输出/取消降级、重试、运行记录；mock 服务端到端验证通过。**真实外部 AI 服务未实测**，仍待最终验收                                                                                                                                                                                                                  |
| 人工精修（富文本/标注/步骤操作）                               | 已实现：加粗/颜色/高亮/批注；划线/箭头/矩形/文字/马赛克/锁定；拖拽与按钮排序、合并、拆分、替换截图、前后帧切换、历史版本回滚                                                                                                                                                                                                                                                             |
| 人工内容不被 AI 覆盖                                           | 已实现并由 E2E 验证（运行中人工编辑保留、失败保留模板、取消保留原文、唯一显式覆盖需二次确认且归档旧版）                                                                                                                                                                                                                                                                                  |
| 导出前预检与 PDF / HTML / Markdown 导出                        | 已实现（迭代三）：导出时主进程重新预检（四类阻断 + 指纹过期）；PDF 保留文字样式/高亮/批注，图片标注与马赛克已烘焙；HTML 为无脚本自包含单文件；Markdown 逐项确认颜色/高亮/批注锚点降级（批注转文末文字，图片标注与马赛克仍烘焙，含马赛克不阻断 Markdown）；迭代四导出 E2E 开发版/打包版/安装版均 41/41；样例见 `docs/evidence/iter-3/examples/`；未验超大导出/磁盘不足（限制第 1、14 条） |
| 示例数据一键加载                                               | 已实现，2 个示例（带格式演示）；新首页一键加载通过验证                                                                                                                                                                                                                                                                                                                                   |
| ≥3 次迭代与 Git 提交历史                                       | **已满足**：公开仓库含四轮提交历史与附注标签 `iter-1-recording`、`iter-2-editor-ai`、`iter-3-qa-release`、`iter-4-recording-ui`；每轮有迭代记录与证据                                                                                                                                                                                                                                    |
| 录制性能与验收证据                                             | 迭代一性能（点击→落盘 P95 414.03 ms）与安装验收已通过；迭代四新增采集在单测/录制 E2E 35 项与彩排 42 项中验证；3 分钟演示视频与 5 分钟口述彩排仅脚本就绪、待作者本人完成，全新 Windows 账户/VM 与真实外部 AI 未验收                                                                                                                                                                       |
| 五件套（安装包、源码、≤3 分钟视频、AI 使用说明、作品说明文档） | 迭代四新安装包已构建并覆盖安装本机，公开源码仓库已推送；**视频、最终作品说明文档、AI 使用说明仍待作者定稿/录制**（3 分钟脚本草稿已备）；132 页开发方案与一页纸位于 `D:\个人作品\`，属开发方案而非最终作品说明文档                                                                                                                                                                        |

### 课程交付物现状

- 安装包：`release/WindowRecipe-1.0.0-x64-setup.exe`（迭代四构建 + 2026-12-18 图标更新重建，SHA-256 `9A564FED372034844E4BFE6F9E52E71A707812F39314D99EA5E1C1F03BEEB8A5`，128,817,153 字节；已覆盖安装本机，安装版 exe 提取图标已核对为新深蓝黑图标）
- 公开源码仓库：<https://github.com/atop49/windowrecipe>
- 开发方案（132 页 PDF / Word）与一页纸：位于 `D:\个人作品\`（仓库上一级）
- 迭代记录：[docs/iterations/iter-1.md](docs/iterations/iter-1.md)、[docs/iterations/iter-2.md](docs/iterations/iter-2.md)、[docs/iterations/iter-3.md](docs/iterations/iter-3.md)、[docs/iterations/iter-4-recording-ui.md](docs/iterations/iter-4-recording-ui.md)
- 测试报告：[docs/test-report.md](docs/test-report.md)
- 证据：`docs/evidence/iter-1/`（E2E、perf、rehearsal、clean-install）、`docs/evidence/iter-2/`（`rehearsal/`、`packaged-ai/`）、`docs/evidence/iter-3/`（`ui/`、`examples/`、`export-e2e/`、`packaged-export/`、`rehearsal/`）、`docs/evidence/iter-4/`（`ui/`、`exports/`、`rehearsal/`、`logs/`、`icon/`、`migration-check.txt`）
- 5 分钟人工彩排执行单：`docs/evidence/iter-1/rehearsal/5min-rehearsal-script.md`（待作者本人执行）
- 3 分钟演示脚本：`docs/evidence/iter-3/demo-script-3min.md`（脚本草稿，视频待录制）
- 演示视频、AI 使用说明、最终作品说明文档：待作者在迭代四基础上录制/定稿
