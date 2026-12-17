# WindowRecipe

**桌面操作捕获与 AI 图文教程制作工具**（Windows 桌面应用）

WindowRecipe 把一次桌面操作（点击、输入段、窗口切换）捕获为带截图的步骤草稿，用 OpenAI 兼容接口生成中文初稿（AI 不可用时保留本地模板），随后在应用内精修文字与图片、管理步骤状态，并为后续的导出与预检做好准备。

> 当前进度（2026-12-17）：**迭代二完成的是“编辑器 + 图片标注 + 步骤状态机 + AI 初稿”闭环，产品整体仍不是最终交付。** 公开仓库：<https://github.com/atop49/windowrecipe>（`main` 分支，迭代一标签 `iter-1-recording`；迭代二标签 `iter-2-editor-ai` 随本次提交创建并推送）。
>
> 迭代二验证结果：单测 **74 项**（5 个文件）、主 E2E **42 项断言**、AI E2E **25 项断言**（开发版与打包版各 25/25）、打包版彩排 **42/42**、`npm run verify` 通过；新安装包 SHA-256 见[打包发布](#打包发布)。**导出 PDF / HTML / Markdown 与导出前确定性预检属于迭代三，尚未实现**，界面中也没有这些入口。

![迭代二编辑器（打包版彩排截图）](docs/evidence/iter-2/rehearsal/05-editor-after-stop.png)

## 目录

- [迭代二已实现](#迭代二已实现)
- [尚未实现与已知限制](#尚未实现与已知限制)
- [快速开始](#快速开始)
- [使用方式](#使用方式)
- [AI 配置、隐私与保护规则](#ai-配置隐私与保护规则)
- [技术架构](#技术架构)
- [开发与测试](#开发与测试)
- [打包发布](#打包发布)
- [课程对齐与交付状态](#课程对齐与交付状态)

## 迭代二已实现

| 能力                                      | 说明                                                                                                                                                                                                                                                                           |
| ----------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 富文本编辑（Tiptap 3 / ProseMirror JSON） | 步骤标题/正文、教程标题/简介可编辑；正文支持**加粗、文字颜色、背景高亮、批注锚点**、撤销/重做与纯文本粘贴；保存为受 zod 校验的 JSON，文本来源标记与修改回退规则统一在主进程执行                                                                                                |
| 批注                                      | 选中文字后填写批注，生成锚定 mark 并在正文下方显示 `[序号]` 批注条目，可删除；原文字被删改后批注失效，不强行恢复旧文字                                                                                                                                                         |
| 图片标注（Konva）                         | 工具：选择、划线、箭头、矩形、文字、马赛克；5 种描边颜色、4 档线宽、4 档马赛克块大小；矩形/线段/文字可拖动与缩放（8 个手柄），形状可锁定（锁定后不可选中/移动/删除）、可删除；坐标以原图像素存储，150% DPI 屏幕下按画布缩放换算                                                |
| 马赛克与敏感自查                          | 马赛克以**不透明块**记录（仅当遮罩面积有效才计数）；每步独立敏感状态：未检查 / 无敏感信息 / 已打码；修改截图或标注后自动回到“未检查”                                                                                                                                           |
| 步骤操作                                  | 拖拽或上移/下移排序；合并相邻两步（保留首步文本，后步截图与标注作为补充）；按正文光标位置拆分本步；删除本步与撤销最近一次删除；替换截图（长边≤4096，比例变化>5% 时清空标注）                                                                                                   |
| 状态机与确认门禁                          | `ai_draft → edited → confirmed`；任何内容改动回退 `edited` 且 `revision+1`；确认前服务端校验标题/正文非空、截图存在可读、敏感状态为“无敏感信息”或有效“已打码”，并要求 `baseRevision` 匹配。确认不能绕过门禁；已确认步骤再编辑会自动退回“已编辑”                                |
| 自动保存与冲突处理                        | 编辑 600 ms 防抖自动保存、失焦立即保存、每 2 s 强制刷盘；串行请求；数据版本冲突时顶部显示冲突条，可选择“恢复服务器版本”或“保留我的副本重试”                                                                                                                                    |
| 历史版本与回滚                            | 每次人工/AI/回退保存都会把旧版本归档到 `step_revisions`；历史抽屉可查看版本并回滚（只回滚标题/正文/来源，把当前版本归档为 rollback，不覆盖截图与标注）                                                                                                                         |
| AI 初稿（OpenAI 兼容 Chat Completions）   | 在设置页填写 Base URL、模型名与 API Key；录制结束后若已启用且开启自动生成，**编辑器立即以本地模板草稿打开**，AI 在后台按批（≤8 步/批、并发 2）生成中文标题与描述并写回；封面标题/简介也可由 AI 生成；失败、超时、鉴权、限流、非法 JSON、批内部分失败与取消都有确定行为         |
| 人工内容保护                              | AI 批量写回只作用于 `workflow_state=ai_draft`、`text_source∈{ai,template}`、仍为纯文本且未被人工修改的步骤；人工编辑过的步骤自动跳过并保留原文；教程标题/简介被人工改过后不会覆盖。唯一能替换人工内容的入口是显式“重新生成本步”，需二次确认，先把旧版本归档，失败/超时保留原文 |
| 安全存储与运行记录                        | API Key 由主进程用 Electron `safeStorage` 加密后存储，界面/日志/运行记录不返回明文；`ai_runs` 记录每次任务类型、状态、步数统计、耗时与错误码，不保存 Key、原始提示词或正文；设置页“测试连接”和“清除 Key”可用                                                                   |
| 迭代一能力                                | 全局热键（开始/停止/暂停）、托盘、录制悬浮条、连点合并、输入段聚合、密码框不存原文、窗口切换上下文、手动补步、UIA/GDI 原生截图及回退、示例一键加载、回收站、打包与安装。详见 [迭代一记录](docs/iterations/iter-1.md)                                                           |

## 尚未实现与已知限制

1. **导出与导出前预检属于迭代三**：PDF / HTML / Markdown 导出、离屏烘焙、缺截图/缺描述/未确认/未打码的导出前确定性预检均未实现；界面不显示这些入口。
2. **真实外部 AI 供应商未验收**：自动化仅用本地 mock OpenAI 兼容服务验证协议与全部失败分支；没有向真实收费接口发过请求。用户需自行配置可用接口；不同模型对“严格 JSON / 中文短句”的遵循度可能不同，失败会回退本地模板。
3. **AI 批量重写只针对纯文本步骤**：内置的 2 个示例教程每步都带演示用格式/批注，因此对示例点击“生成 AI 初稿”可能提示“没有需要 AI 改写的步骤”（已确认/已人工编辑/带富文本标记的步骤会被跳过）。要体验 AI 改写，请先录制一段新操作（新录制草稿的步骤为纯文本本地模板；若开启自动生成，停止后会立即由 AI 写回），或使用“重新生成本步”（需确认，会把该步替换为纯文本 AI 稿并保留旧版本）。
4. **修改正文与修改标题的来源规则不同**：仅修改步骤标题不会把 `text_source` 改为“人工编辑”（它仍显示“本地模板/AI 初稿”），但 `workflow_state` 会变为“已编辑”，AI 同样不会再写回；修改正文（纯文本变化）才会置 `text_source=manual`。教程标题/简介人工修改后来源分别置为“人工编辑”。
5. **AI 重新生成会取消当前步的批注与格式**：旧版本归档后可回滚；AI 返回纯文本，不保留该步的 mark/comment；图片与标注不变。
6. **AI 只发文本、不发截图**：请求体包含步骤事件摘要、目标标签/快捷键摘要、输入摘要（密码永不保存，永远不是原文）、当前标题/描述，以及（仅当用户开启“向 AI 发送窗口标题”时）窗口标题；不上传截图、文件路径、其他教程内容或 Key。
7. **回滚只覆盖文字**：版本历史不包含截图/标注/敏感状态；永久删除（彻底删除）后无法从回收站或版本库恢复，只有软删除可撤销。
8. **无 AI 时无自动重试队列**：失败后保留当前内容与来源标记（`fallback`），需要用户点击“生成 AI 初稿”/“重新生成本步”手动重试；未实现后台定时重试。
9. **现代记事本/WinUI 输入读取、真实密码框遮罩、多显示器/不同缩放、长时录制、崩溃恢复**未验收；当前开发机为单屏 150% 缩放。
10. **只支持 Windows 10/11 x64**；安装包未签名，SmartScreen 可能提示；无自动更新；`npmRebuild:false`（升级 Electron 后须重新验证原生模块）。
11. **本机安装版与当前新包**：用户机器上此前安装的副本可能仍是迭代一版本；当前新包位于 `release/WindowRecipe-1.0.0-x64-setup.exe`，需要退出旧程序后重新运行安装包覆盖安装。迭代二在打包版 `win-unpacked` 上完成 AI E2E 25/25 与彩排 42/42（因已运行实例占用默认热键，彩排改用 `WR_REHEARSAL_ALT_HOTKEYS=1` 的备用热键）。**迭代二未重新执行安装版干净默认数据目录验收**；迭代一已执行过 38/38（见测试报告 §10）。
12. **5 分钟人工口述彩排仍待作者本人执行**；全新 Windows 测试账户/VM 未验收。
13. **记录测试事故**：迭代一测试中曾误用用户已打开的记事本窗口作为靶机并结束了该进程；此后所有录制测试均使用自建隔离靶机与临时数据目录。详见迭代一记录 §4.5。

### 安全与隐私提示

- 录制会捕获当前显示器画面并保存在本机；**不要录制你不想留存本机的敏感信息**。应用内的马赛克/划线等标注只修改教程数据，不会擦除本地原始截图。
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

退出正在运行的旧版 WindowRecipe，运行 `release/WindowRecipe-1.0.0-x64-setup.exe`，按安装向导完成覆盖安装。安装包未签名，Windows SmartScreen 可能提示；选择“更多信息 → 仍要运行”。

- 安装包：`release/WindowRecipe-1.0.0-x64-setup.exe`
- 免安装目录：`release/win-unpacked/WindowRecipe.exe`
- 安装包 SHA-256：`94D82DA9C96BBAFA3AA37174376317B212A2BDE8045FAEFC04A0C7BF3E5C8269`（128,642,811 字节，2026-12-17 18:40 生成）

### 方式 B：从源码运行

```powershell
cd D:\个人作品\windowrecipe
$env:ELECTRON_RUN_AS_NODE = $null
npm install
npm run build:uia      # 编译 resources/UiaHelper.exe（源码修改后需要）
npm run dev            # 开发模式启动
```

> `npm install` 可能提示 `electron-winstaller`、`uiohook-napi` 等安装脚本被忽略；本机环境使用已安装的预编译二进制并完成了构建与运行验证。若在新机器遇到 `better-sqlite3` 或 `uiohook-napi` 加载失败，请先确认 Node/Electron 版本与二进制 ABI 匹配，再执行 `npm run build:uia` 与 `npm run verify`。

### 推荐体验路径（约 3 分钟）

1. 打开“快捷键”页面 → 切到“AI 助手”标签 → 填入可用的 OpenAI 兼容接口 Base URL、模型名、API Key → “保存设置” → “测试连接”。没有接口可跳过，直接用本地模板继续编辑。
2. 回到教程库，点击“开始录制”（或按 `Ctrl+Alt+R`），在自建的测试窗口中点击并输入 `hello world`，再按 `Ctrl+Alt+S` 停止。主窗口自动打开刚生成的教程；若已启用自动 AI 且保存了 Key，顶部会先显示 AI 运行横幅，完成后步骤与封面显示“AI 初稿”来源。
3. 选中一个步骤：选中正文文字试加粗/颜色/高亮/加批注；在截图上画箭头/矩形/马赛克/文字；把敏感自查改为“已打码”或“无敏感信息”；点“确认本步”。
4. 试“合并下一步”“拆分本步”“上移/下移”、历史版本回滚、“重新生成本步”。也可加载内置示例，体验富文本、批注、标注、版本与确认（示例步骤带格式，AI 批量初稿会跳过它们）。

## 使用方式

### 录制一次操作

1. 按 `Ctrl+Alt+R`（或点击右上角“开始录制”）。主窗口自动隐藏，屏幕底部出现悬浮控制条。
2. 在目标应用中正常点击、输入或切换窗口：
   - 同一区域 1.2 s 内的连续点击合并为一条“点击 N 次”；
   - 键盘输入按输入段合并，1.5 s 空闲后收口；密码框内容不保存；
   - 切换前台窗口会产生“切换到「应用/窗口标题」”的上下文步骤。
3. 按 `Ctrl+Alt+S` 停止（或点悬浮条“停止”）；录制中可按 `Ctrl+Alt+P` 暂停/继续；也可点悬浮条“+ 补一步”手动补充步骤。
4. 停止后主窗口恢复并自动打开刚生成的草稿教程（本地模板已生成，AI 是否运行取决于设置）。

### 快捷键

- `Control+Alt+R` 开始录制；`Control+Alt+S` 停止录制；`Control+Alt+P` 暂停 / 继续
- 左侧“快捷键”页面可修改；修改后立即注册，若已被其他程序占用，旧快捷键保持不变并提示；可“恢复默认”或“重试注册”。

### 教程库与回收站

- **教程库**：搜索、按“全部/草稿/已导出”筛选、打开教程、重命名。
- **回收站**：移入回收站的教程可恢复；点击“彻底删除”后须输入 `彻底删除` 才能永久删除记录与截图。
- **示例未修改复用**：再次加载示例时，若示例从未被修改则复用已有副本；修改过后再次加载会生成新副本。

### 编辑器

- **顶部**：教程标题（点击即可改写）、自动保存状态、标题/简介来源、“生成 AI 初稿”/“取消任务”、“历史版本”、“确认本步”。
- **步骤栏**：拖拽调整顺序（也支持上移/下移）；键盘操作可聚焦步骤按钮，用按钮完成排序与结构操作；合并、拆分、删除与撤销删除。
- **文字说明**：工具栏支持加粗、7 种颜色、8 种高亮色与“添加批注”；只接受纯文本粘贴；每次修改都会排队保存。
- **截图与标注**：在图片上直接点选/拖动/缩放形状；马赛克块不透明度 100%；锁定形状后不可误拖动；选中后可用“删除标注”移除。
- **右侧检查栏**：工作流状态、修订号、来源（本地模板/AI 初稿/人工编辑/AI 应用/回退）、敏感自查、确认门禁说明；下方可编辑教程简介并保存。
- **历史版本**：列出该步骤的归档版本，支持回滚标题/正文（当前版本归档为 rollback）。
- **重新生成本步**：需二次确认；成功返回纯文本 AI 稿，并保留旧版本可回滚。
- **冲突处理**：若其它窗口/任务更新了同一步骤，保存失败并在顶部显示冲突条；可选恢复服务器版本或保留自己的副本重试。

### 数据位置

默认在 `%APPDATA%\windowrecipe`（例如 `C:\Users\<用户名>\AppData\Roaming\windowrecipe`），设置页会显示实际路径。可用环境变量 `WR_USER_DATA_DIR` 覆盖（测试用）。

- `windowrecipe.db`：SQLite 数据库（迁移版本 3）
- `assets/tutorials/<tutorialId>/<uuid>.png`：原始截图
- `samples/`：加载后的示例资源
- `logs/`：主进程日志
- `backups/`：数据库备份

## AI 配置、隐私与保护规则

### 配置项（快捷键 → AI 助手）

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
│  LibraryPage（教程库/回收站）                                                             │
│  EditorPage（步骤/富文本/标注/敏感自查/版本/确认/AI 横幅）                                │
│    ├─ RichTextEditor（Tiptap 3：加粗/颜色/高亮/批注）                                     │
│    ├─ AnnotationEditor（Konva：划线/箭头/矩形/文字/马赛克/锁定）                         │
│    └─ HistoryPanel 等                                                                     │
│  SettingsPage（快捷键 + AI 助手 + 数据隐私）   RecordingHud（#/hud）                      │
└───────────────────────────────▲─────────────────────────────────────────────────────────┘
                                │ preload contextBridge：window.windowRecipe 白名单 API
┌───────────────────────────────┴─────────────────────────────────────────────────────────┐
│ 主进程 Main（Electron 43 / Node）                                                       │
│  index.ts（窗口/托盘/HUD/单实例/CSP/资产协议/自动 AI 任务调度）                           │
│  ipc.ts（zod 校验的统一 IPC 契约）                                                       │
│  recording/controller.ts（录制状态机、合并、输入段、截图队列、模板）                      │
│  recording/systemAdapter.ts / uiaClient.ts / windowsAdapter.ts / perf.ts                  │
│  services/tutorialService.ts · stepService.ts（状态机/门禁/排序合并拆分/版本/换图）       │
│  services/ai/aiClient.ts · aiDraftService.ts · aiRunRepository.ts · aiPrompts.ts · safeKey.ts │
│  db/connection.ts · migrations.ts（v3）· repositories（SQLite WAL，7 张表）               │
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
│  │  ├─ db/                 SQLite 连接、迁移（v1–v3）、仓储（tutorial/step/aiRun/settings…）
│  │  ├─ recording/          控制器、系统适配器、UIA 客户端、窗口适配器、性能采样
│  │  └─ services/           教程/步骤/示例/热键/设置；ai/ 下为 AI 客户端、提示词、安全 Key、初稿流水线
│  ├─ preload/              windowRecipe API 注入
│  ├─ renderer/             React 页面与组件（EditorPage、RichTextEditor、AnnotationEditor、SettingsPage…）
│  └─ shared/               契约、常数、错误、zod schema、规则（stateMachine、richTextOps、render 等）
├─ resources/               UiaHelper.cs/exe、图标、示例图片与示例数据
├─ scripts/                 build-uia-helper.ps1、build-samples.mjs
├─ tests/
│  ├─ unit/                 Vitest 单元测试（5 个文件，74 项）
│  ├─ e2e/                  主 E2E（run-e2e.mjs，42 项）与 AI E2E（run-e2e-ai.mjs，25 项）+ 隔离靶机
│  ├─ perf/                 点击→落盘与钩子耗时基准（run-perf.mjs、InputInjector.cs）
│  ├─ rehearsal/m1.mjs      现场彩排与安装版彩排（默认断言 38；备用热键 42 项断言）
│  ├─ perf-artifacts/       性能基准输出与 InputInjector.exe
│  └─ e2e-artifacts/        E2E 最近一次输出（截图、last-run.json、ai-last-run.json）
├─ docs/
│  ├─ iterations/iter-1.md  迭代一记录（含 §9 收尾补测）
│  ├─ iterations/iter-2.md  迭代二记录（范围、实现、验证、遗留、证据索引）
│  ├─ test-report.md        测试报告（迭代一 §1–§10；迭代二补充见 §11）
│  └─ evidence/iter-1/、iter-2/  截图、请求记录、彩排与 E2E 结果
├─ electron-builder.yml     打包配置（NSIS + 免安装目录）
├─ electron.vite.config.ts  三进程构建配置
├─ eslint.config.mjs、.prettierrc.json、tsconfig*.json
└─ package.json
```

### 关键版本

Electron 43.10.0 · React 19.3 · TypeScript 5.9 · electron-vite 6.0 · better-sqlite3 13.2 · uiohook-napi 1.5.5 · zod 4.6 · Vitest 5.1 · Playwright 1.66 · electron-builder 26.18 · Tiptap 3.35.2 · Konva 10.14 · react-konva 19.3.2。

## 开发与测试

所有命令在 `windowrecipe/` 目录下执行；如终端里 `Electron` 以 Node 模式运行，先执行 `$env:ELECTRON_RUN_AS_NODE = $null`。

| 命令                              | 作用                                                                                                                                                                |
| --------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `npm run dev`                     | 启动 electron-vite 开发模式（主窗 + 悬浮条）                                                                                                                        |
| `npm run typecheck`               | `tsc --noEmit` 检查主进程与渲染层两套 tsconfig                                                                                                                      |
| `npm run lint`                    | ESLint（TypeScript、React Hooks、依赖边界规则）                                                                                                                     |
| `npm run format` / `format:check` | Prettier 格式化 / 只检查不改写                                                                                                                                      |
| `npm test`                        | Vitest 单元测试（5 个文件，74 项）                                                                                                                                  |
| `npm run test:e2e`                | 主 E2E（Playwright + Electron，42 项断言；需先 `npm run build` 且 `UiaHelper.exe` 已编译）                                                                          |
| `npm run test:e2e:ai`             | AI E2E（隔离数据目录 + 本地 mock OpenAI 服务，25 项断言；可设 `WR_E2E_EXE` 指向打包版 exe、`WR_E2E_OUT` 指定证据输出目录）                                          |
| `npm run perf`                    | 点击→落盘延迟与钩子耗时基准（Playwright + 真实系统输入；产物在 `tests/perf-artifacts/`）                                                                            |
| `npm run test:rehearsal`          | 现场彩排（打包版；`WR_REHEARSAL_ALT_HOTKEYS=1` 使用备用热键，`WR_REHEARSAL_EXE`、`WR_REHEARSAL_USE_DEFAULT_DATA`、`WR_REHEARSAL_EVID`、`WR_REHEARSAL_PORT` 可覆盖） |
| `npm run verify`                  | typecheck + lint + 单测 + 构建（`build` 内会重新编译 UIA 助手）                                                                                                     |
| `npm run build:uia`               | 用 `csc.exe` 编译 `resources/UiaHelper.exe`                                                                                                                         |
| `npm run build`                   | electron-vite 生产构建到 `out/`                                                                                                                                     |
| `npm run package`                 | 构建 + 编译 UIA 助手 + electron-builder NSIS 安装包（`release/`）                                                                                                   |
| `npm run package:dir`             | 仅生成免安装目录 `release/win-unpacked/`                                                                                                                            |

### 已执行的验证结果（2026-12-17）

- `npm run format`、`npm run lint`、`npm run typecheck`、`npm test`：通过；单测 **5 个文件 / 74 项**（shared 19、iteration2 规则 17、aiClient 11、db 7、recording 20）
- `npm run verify`：通过（typecheck、lint、74 项单测、生产构建、UIA 助手编译）
- `npm run test:e2e`：**42 项断言通过**；证据 `tests/e2e-artifacts/last-run.json` 与截图；此前迭代一的 37 项断言脚本已升级为迭代二编辑流程
- `npm run test:e2e:ai`：开发版 **25 项断言通过**；以 `WR_E2E_EXE=release/win-unpacked/WindowRecipe.exe`、`WR_E2E_OUT=docs/evidence/iter-2/packaged-ai` 复跑：**打包版 25/25 通过**（覆盖 AI 失败回退→手工重试、运行中人工编辑不被覆盖、取消任务；0 页面错误）
- `npm run package`：通过；新安装包 `release/WindowRecipe-1.0.0-x64-setup.exe`，128,642,811 字节，SHA-256 `94D82DA9C96BBAFA3AA37174376317B212A2BDE8045FAEFC04A0C7BF3E5C8269`
- 打包版彩排（备用热键）：**42/42 断言通过**，34,554 ms；热键响应 60 / 17 / 21 / 38 ms；录制中内存均值 600.9 MB、CPU 约 0.9% 整机（32 逻辑核折算）；空闲 751.3 MB。证据：`docs/evidence/iter-2/rehearsal/`
- 迭代一保留记录：性能基准点击→落盘 P95 **414.03 ms**（旧路径 875.67 ms）、钩子回调内 P99 0.03/0.28 ms（达标，迭代二未修改截图链路）；迭代一现场彩排与安装版干净数据目录彩排各 38/38。详见 [docs/test-report.md](docs/test-report.md) §10 与 [迭代二记录](docs/iterations/iter-2.md)
- 公开仓库：<https://github.com/atop49/windowrecipe>（`main` 分支 + 迭代一标签 `iter-1-recording`；迭代二标签 `iter-2-editor-ai` 随本次提交创建并推送）

### 未完成 / 边界

- 本人 5 分钟口述彩排仍待作者执行；全新 Windows 测试账户/VM 验收未做；多显示器、真实密码框、长时稳定性、崩溃恢复、真实外部 AI 供应商未验收；导出/预检属迭代三；不掩盖这些缺口，完成度对照以本清单为准。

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
- 当前安装包：`release/WindowRecipe-1.0.0-x64-setup.exe`（迭代二构建，128,642,811 字节，SHA-256 见上）。`release/` 被 `.gitignore` 忽略，不会随 GitHub 仓库上传，请通过本地/网盘/Release 附件单独分发。

## 数据与隐私

- 所有教程、截图与 AI 配置默认只保存在本机用户数据目录；未启用 AI 时不访问网络。启用 AI 后仅主进程向用户配置的 Base URL 发出 HTTPS 请求（本地回环 HTTP 仅用于测试）。
- API Key 经 `safeStorage` 加密后存于设置表，渲染层、日志、AI 运行记录不含明文；Key 输入框只写不读。
- 密码框不保存字符，输入段摘要上限 200 字；不保存全量按键日志。
- 测试使用临时 `WR_USER_DATA_DIR`，不污染日常数据。录制测试请使用自建/可丢弃的窗口；不要用用户已打开的应用作为“靶机”。
- 软删除（回收站）保留记录与截图，恢复可还原；彻底删除会删除记录与对应图片文件（`safeDeleteFile` 仅允许删除数据目录内资产路径）。

## 课程对齐与交付状态

| 课程要求                                                       | 当前状态（迭代二，2026-12-17）                                                                                                                                                      |
| -------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Windows 桌面应用、界面有设计感                                 | 已有可安装桌面应用；教程库、三栏编辑器（Tiptap 富文本、Konva 标注、检查栏）、AI 设置页与悬浮条；证据截图见 `docs/evidence/iter-2/`                                                  |
| 全局快捷键录制 + 托盘常驻                                      | 已实现并实测（迭代一合成热键彩排；迭代二打包版以备用热键彩排 42/42）                                                                                                                |
| 点击触发截图、快速连点合并                                     | 已实现；单测与真实录制/彩排验证                                                                                                                                                     |
| AI 核心初稿 / 模板回退                                         | **已实现“迭代二范围”**：OpenAI 兼容接口、Key 加密、后台批处理、失败/超时/非法输出/取消降级、重试、运行记录；mock 服务端到端验证通过。**真实外部 AI 服务未实测**，迭代三仍需最终验收 |
| 人工精修（富文本/标注/步骤操作）                               | 已实现：加粗/颜色/高亮/批注；划线/箭头/矩形/文字/马赛克/锁定；拖拽与按钮排序、合并、拆分、替换截图、历史版本回滚                                                                    |
| 人工内容不被 AI 覆盖                                           | 已实现并由 E2E 验证（运行中人工编辑保留、失败保留模板、取消保留原文、唯一显式覆盖需二次确认且归档旧版）                                                                             |
| 导出前预检与 PDF / HTML / Markdown 导出                        | **未开始（迭代三）**                                                                                                                                                                |
| 示例数据一键加载                                               | 已实现，2 个示例（带格式演示）                                                                                                                                                      |
| ≥3 次迭代与 Git 提交历史                                       | **部分满足**：公开仓库含迭代一完整历史（`b555b8e`、`34b4ba0`、`f185cc8`）与标签 `iter-1-recording`；迭代二提交与标签随本次收尾产生；迭代三尚未开始                                  |
| 录制性能与验收证据                                             | 迭代一性能与安装验收已通过（有边界，见测试报告）；迭代二验证见上；人工 5 分钟口述彩排待本人，全新 Windows 账户/VM 未验收                                                            |
| 五件套（安装包、源码、≤3 分钟视频、AI 使用说明、作品说明文档） | 新安装包与公开源码仓库已具备；视频、最终说明文档、AI 使用说明待迭代三后定稿（132 页开发方案与一页纸位于 `D:\个人作品\`）                                                            |

### 课程交付物现状

- 安装包：`release/WindowRecipe-1.0.0-x64-setup.exe`（迭代二构建；用户已安装副本可能仍为迭代一，需重新运行安装包覆盖）
- 公开源码仓库：<https://github.com/atop49/windowrecipe>
- 开发方案（132 页 PDF / Word）与一页纸：位于 `D:\个人作品\`（仓库上一级）
- 迭代记录：[docs/iterations/iter-1.md](docs/iterations/iter-1.md)、[docs/iterations/iter-2.md](docs/iterations/iter-2.md)
- 测试报告：[docs/test-report.md](docs/test-report.md)
- 证据：`docs/evidence/iter-1/`（E2E、perf、rehearsal、clean-install）、`docs/evidence/iter-2/`（`rehearsal/`、`packaged-ai/`）
- 5 分钟人工彩排执行单：`docs/evidence/iter-1/rehearsal/5min-rehearsal-script.md`（待作者本人执行）
- 演示视频、AI 使用说明、最终作品说明文档：待迭代三完成后制作
