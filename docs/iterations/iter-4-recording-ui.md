# 迭代四记录：录制采集增强、双帧截图与界面重构

> 日期：2026-12-17（21:45–22:50）　轮次：迭代四（用户实测反馈后的修复与改版）　基线：提交 `eb7f740`（迭代三收尾）
>
> 状态：**四项已确认改造已实现并通过自动化验证；新安装包已覆盖安装到本机旧版并完成安装版验收**。仍需作者本人完成：3 分钟演示视频、5 分钟人工口述彩排、最终五件套文档定稿；全新 Windows 测试账户/VM、真实外部 AI 供应商、多显示器和长时录制压力仍未验收。

## 1. 背景与用户确认

用户在实测后反馈四类问题：

1. 漏录步骤（例如只记录左键，右键菜单、拖拽、滚轮、独立按键和纯窗口切换没有形成步骤）；截图可能拍到后续操作后的画面，导致图文不符。
2. 点击悬浮窗的“补一步”反而多出步骤——全局钩子把对 WindowRecipe 自身窗口的点击也录入了。
3. 界面不够简洁：导航里缺少独立的“开始录制”模块，AI 配置与快捷键挤在同一个页面，导出记录只在编辑器弹窗里，悬浮条常驻屏幕底部的宽条遮挡画面。
4. 品牌色是墨绿色，希望改为深蓝黑 `#131926`、主视觉仍以白色为主，其他辅助色与之协调。

诊断后提出的四项方案经用户逐项确认：

- 采集范围采用“常用操作都录”：左键、右键、拖拽、滚轮（合并成步）、常用导航按键（回车、Tab、Esc、方向键等）、独立窗口切换；不记录鼠标移动/悬停与密码内容；提供“详细模式 / 精简模式”切换。
- 截图采用“操作前 + 操作后”双帧，默认展示操作后画面，编辑器可切换查看操作前帧；原图文件不覆盖。
- 侧栏改为“教程库 / 开始录制 / AI 助手 / 导出记录 / 回收站”，底部为“设置”；导出记录保留为独立模块；编辑器三栏结构不大改，仅统一视觉。
- 品牌色改为深蓝黑 `#131926`，整体以白色为主，辅助色采用冷蓝、紫、琥珀、红等功能色并保持协调；移除墨绿色。

## 2. 实现内容

### 2.1 录制采集与截图

- **操作类型扩展**（`src/shared/schemas/step.ts`、`context.ts`、`src/main/db/migrations.ts`）：步骤 `actionType` 增加 `right_click`、`drag`、`scroll`、`key`；步骤上下文新增操作前帧（`beforeScreenshotPath`、`beforeImageWidth`、`beforeImageHeight`）、拖拽起止/距离、滚动方向与步数、按键名/次数、上一窗口标题、窗口与控件信息等可选字段。数据库迁移 **v4 `actions_pointer_scroll_key`** 重建 `steps` 与 `step_revisions` 以更新 `CHECK` 约束。
- **事件监听**（`src/main/recording/windowsAdapter.ts`、`keys.ts`）：`uiohook-napi` 现在监听鼠标左/右键按下、左键松开、滚轮与键盘按下；`InputSink` 暴露 `onMouseDown / onMouseUp / onWheel / onKeyDown`。补齐 Windows 扩展键码与滚轮方向换算（修复了最初左右/上下方向相反的问题）。
- **控制器**（`src/main/recording/controller.ts`）：
  - 详细/精简模式与“是否保留操作前帧”读取自设置；录制开始后不再变化。
  - 左键连点合并规则沿用；右键点击生成独立步骤；按住左键移动超过距离阈值后松开生成“拖动”步骤，不再重复生成点击步骤；滚轮按“同一窗口 + 同一方向 + 连续滚动”合并，静止后收口；单独的回车/Tab/Esc/方向键/F 键等按时间段合并成一条“按键”步骤，输入过程中的按键仍并入输入/点击步骤，修饰键组合仍记为快捷键；密码框内容始终不保存。
  - 独立切换前台窗口由轮询检测，持续稳定后才形成步骤；由一次点击/输入触发的窗口切换合并进该操作步骤的上下文，消除重复的“切换到……”步骤；过滤悬浮窗/工具窗和 WindowRecipe 自身窗口。
  - **操作前帧**：在动作发生瞬间立即截取并排队落盘；**操作后帧**：在操作后等待界面变化稳定（短轮询、上限约 1.2 s）再截取，避免把下一步操作后的画面配给上一步。截图优先走 UIA 助手的原生 GDI 捕获，失败回退 `desktopCapturer`。
  - **点击自身过滤**：主进程把主窗口、悬浮窗的物理屏幕矩形传入控制器；落在 WindowRecipe 自身窗口（主窗/HUD）的鼠标按下、窗口切换不进入录制队列。
  - 手动补一步只新增一条 `manual` 步骤（附带截图）；补一步/暂停/继续/停止等按钮点击不再额外生成点击或窗口切换步骤。暂停/停止时收口尚未完成的滚动、按键等分段。
- **悬浮窗（RecordingHud）**：主进程以 `transparent`、无边框、`showInactive()` 方式显示，不抢目标应用焦点；**收起**为约 176×40 的小胶囊（拖动点、录制红点、计时、步数、展开按钮），**展开**为约 560×92 的操作条（补一步、暂停/继续、停止、收起）；鼠标悬停展开、移出自动收起，也可点击按钮手动切换。默认停靠屏幕右上角；支持按住拖动移动并持久化到 `settings.extra.hudPosition`，展开/收起都保持右上角锚定并限制在当前显示器工作区内。**实现取舍**：由于非聚焦透明窗口上的 CSS `-webkit-app-region: drag` 会抢焦点且无法可靠拖动，改为渲染层 pointer 事件记录位移并通过 IPC `hud:setBounds` 让主进程移动窗口；位置在拖动结束后防抖保存。

### 2.2 界面信息架构与视觉

- **路由与侧栏**（`App.tsx`）：`/` 教程库、`/record` 开始录制、`/ai` AI 助手、`/exports` 导出记录、`/trash` 回收站、底部 `/settings` 设置；保留 `/hud`、`/bake`、`/editor/:id`。录制中侧栏对应项显示红点；录制结束后自动进入编辑器。顶栏不再放置全局录制按钮。
- **教程库**（`LibraryPage.tsx`）：精简 hero（去掉统计数字卡），首屏直接提供醒目的“开始录制”“加载示例”与 AI 状态胶囊；保留搜索、全部/草稿/已导出筛选、教程卡片、内置示例面板。
- **开始录制**（新建 `StartRecordingPage.tsx`）：采集模式卡片（详细/精简，带说明与当前选择）、保留操作前帧复选、大号开始按钮与快捷键提示、采集范围与隐私说明。模式保存为默认偏好。
- **AI 助手**（`SettingsPage.tsx` 的 `mode="ai"`）：独立页面，保留 Base URL、模型、只写不回显的 API Key、保存、测试连接、清除 Key、启用开关、自动初稿、隐私开关与运行记录。
- **导出记录**（新建 `ExportsPage.tsx`）：调取 `export.history()` 并关联教程标题，展示最近 50 条记录的教程、文件名、格式、状态、时间与警告数；每行可“定位文件”“打开教程”。导出操作本身仍在编辑器的“预检与导出”对话框。
- **编辑器**（`EditorPage.tsx`）：保持三栏结构；截图区域新增“操作后 / 操作前”切换，操作前帧只读并标注“仅预览”；其余 Tiptap 富文本、Konva 标注、敏感自查、版本与冲突处理逻辑沿用。顶部按钮统一为“预检与导出”。
- **主题**（新建 `src/renderer/src/theme.css`，在 `main.tsx` 中最后引入）：以 `#131926` 深蓝黑为品牌主色（侧栏深蓝黑渐变、主按钮深色、文字主色），白色/浅冷灰为页面与卡片底色，辅助色：冷蓝 `#4C64E8`（选中/焦点/AI）、紫 `#6D4BD1`（AI 相关）、琥珀（警告）、红（危险/录制点）、绿（成功），圆角、阴影、间距统一收敛。

## 3. 验证结果

所有验证均在 2026-12-17 晚间本轮代码完成、Prettier 格式化之后执行；E2E 使用隔离用户数据目录与自建靶机，未使用或修改用户真实教程数据。

| 验证项                                    | 结果                                                                          | 证据                                                                                                  |
| ----------------------------------------- | ----------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| `npm test`（Vitest，7 个文件）            | **105 项全部通过**（shared 19、iteration2 规则 17、aiClient 11、db 7、recording 28、export 规则 15、export 服务 8） | `docs/evidence/iter-4/logs/verify-final.log`；本轮新增录制采集单测覆盖扩展键码/滚轮方向、右键/拖拽/滚轮合并/按键分段、精简模式、独立切窗、操作前帧、自有窗口过滤与录制偏好 |
| `npm run verify`                          | typecheck、lint、105 单测、electron-vite 构建与 UIA 助手编译全部通过          | `docs/evidence/iter-4/logs/verify-final.log`                                                          |
| `npm run format:check`                    | 全部文件符合 Prettier                                                         | 本地命令输出                                                                                          |
| 主 E2E `npm run test:e2e`（开发版）       | **42/42 断言通过**                                                             | `docs/evidence/iter-4/logs/main-dev-e2e.log`                                                          |
| AI E2E `npm run test:e2e:ai`（开发版）    | **25/25 断言通过**                                                             | `docs/evidence/iter-4/logs/ai-dev-e2e.log`                                                            |
| 录制增强 E2E `npm run test:e2e:recording`（新增） | 开发版 **35/35**；`win-unpacked` 打包版 **35/35**；覆盖安装后的安装版 **35/35** | `docs/evidence/iter-4/logs/recording-{dev,packaged,installed}-e2e.log`                                |
| 导出 E2E `npm run test:e2e:export`        | 开发版 **41/41**；打包版 **41/41**；安装版 **41/41**（新增独立导出记录页与从记录打开教程阶段） | `docs/evidence/iter-4/logs/export-{dev,packaged,installed}-e2e.log`                                   |
| 彩排 `npm run test:rehearsal`             | 开发版 42/42（34,594 ms）；`win-unpacked` **42/42**（33,252 ms）；安装版 **42/42**（31,897 ms） | `docs/evidence/iter-4/rehearsal/{packaged,installed}-rehearsal-result.json` 与 `logs/rehearsal-*.log`  |

录制增强 E2E（`tests/e2e/run-e2e-recording.mjs`，自建 WPF 靶机 + 原生键鼠注入）验证的行为：

- 新侧栏 6 个主要入口及“开始录制”页可见；加载 2 个示例；启动录制后主窗隐藏、HUD 以收起态出现（约 176×40、位于右上角附近）；收起时不渲染操作按钮，悬停后展开并出现“补一步 / 暂停 / 停止”；悬停与点击 HUD 均不抢焦点（前台窗口保持为靶机）。
- HUD “补一步”只新增恰好 1 个手动步骤；移出约 2 秒后 HUD 自动收起；HUD 可拖动到新位置并持久化到设置，随后拖回原位；对 HUD 点击暂停、继续、停止都不会产生新步骤（步骤数 9→9）；HUD 启用防捕获保护（`setContentProtection(true)`）。
- 详细模式实录共 9 步：`manual`（HUD 补一步）、`click`（左键 3 连点合并）、`click`（点击备注输入区，输入 `abc` 附着到该点击步骤）、`right_click`（右键“确认保存”）、`drag`（拖动“确认保存”，记录距离 117）、`scroll`（4 次滚轮合并为 1 步、4 格）、`key`（两次 PageDown 合并为 1 步）、`window_switch`（切到第二个测试窗口，标题正确）。除 2 个非普通操作（手动补录、窗口切换）外，7 个普通操作全部记录了操作前帧；所有主截图与操作前帧均已落盘且非空；输入步骤的操作前/后画面确实不同。
- 精简模式行为由单元测试覆盖（精简模式忽略导航键与滚轮）；E2E 验证开始录制页可切换为精简模式并关闭“保留操作前帧”，重新读取偏好生效，再恢复为详细模式并保留前帧。
- 编辑器内显示“操作后 / 操作前”切换；验证切到操作前画面可加载（2560 宽）再切回操作后。本地抽查桌面截图未出现悬浮条（E2E 同时断言 HUD 已启用防捕获保护）。

彩排（真实热键 + 真实键鼠 + 示例加载 + 录制/合并/输入/暂停/补一步/停止/返回教程库/回收站彻底删除）在打包版与安装版的 42 项断言全部通过；热键响应（开始/暂停/继续/停止）打包版 **38/29/38/42 ms**、安装版 **34/23/25/36 ms**；录制中内存均值 622.6 / 621.6 MB、CPU 折算整机 0.2% / 0.9%（32 逻辑核）、空闲 693.8 / 687 MB。

### 3.1 发现并修复的问题

- 滚轮方向映射曾与期望相反（向上滚变成向下），已修正并加入单测。
- `uiohook` 对部分扩展键（如 Delete/Insert 等）返回的 keycode 缺映射，已补齐并加入单测。
- 自动化靶机在后台无法获得前台焦点导致键盘输入不到控件，测试辅助程序改为带 Alt 键技巧聚焦后再恢复；这是测试工具问题，不影响应用。
- 彩排脚本因 HUD 会自动收起而导致按钮不可见，已在测试中改为先确保 HUD 展开；不是应用缺陷。
- 导出 E2E 因界面文案统一（“预检与导出”）与教程标题位于输入框内而调整断言；属于测试适配。
- 恢复被一次测试输出覆盖的 `docs/evidence/iter-1/rehearsal/` 历史证据（`git restore`）。

## 4. 打包、覆盖安装与数据迁移

- `npm run package` 成功；新安装包 `release/WindowRecipe-1.0.0-x64-setup.exe`：**128,674,795 字节**，生成于 2026-12-17 22:39:57（本地），SHA-256 **`D1BDC7D9EF680E090DDED1D3F74ADB06FBF521F7A9518A069430C02128EE4A7A`**；`release/win-unpacked/WindowRecipe.exe` 版本 `1.0.0`。
- `resources/UiaHelper.exe` 与 `release/win-unpacked/resources/UiaHelper.exe` SHA-256 均为 `6E508B200131DFF1B1E12D4EC7E3CBE3EFB6DE3B8787F08E9F5F573A178D43EA`（原生截屏助手已随本轮重新编译）。
- **覆盖安装**：先正常关闭用户机器上的旧安装版实例（不删除数据），再以 `/S` 静默运行新安装包覆盖到 `C:\Users\王骐\AppData\Local\Programs\WindowRecipe`（每用户安装）；安装版 exe 与 UIA 助手哈希与打包版一致。安装完成后，录制 E2E 35/35、导出 E2E 41/41、彩排 42/42 均直接以安装版 exe 运行并通过（各自隔离数据目录）。当前机器保持安装状态，可直接打开使用。
- **真实用户数据保护**：没有用本机默认数据目录启动新版应用，也没有修改 `%APPDATA%\windowrecipe`。为确认 v4 迁移，将默认数据目录完整复制到 `_work/userdata-migration-check`，以安装版 + `WR_USER_DATA_DIR` 指向副本启动并读取：4 个教程全部可列出（标题与迁移前一致），副本 `PRAGMA user_version=4`，`steps` 表 DDL 已包含 `right_click`。详见 `docs/evidence/iter-4/migration-check.txt`。

## 5. 取舍与未验证边界（如实记录）

1. **迁移版本号说明**：`src/main/db/migrations.ts` 当前为 v1 初始表、v2 `step_confirmed_at`、v3 `export_jobs_cancelled`、v4 `actions_pointer_scroll_key`；此前部分文档（含早期草稿）对版本号的描述与此不一致，以源码为准。AI 运行记录与导出记录字段是在已有表上随迭代加入的；本轮起始 `user_version` 为 3，本轮升级到 4。
2. **真实用户数据只做副本迁移冒烟**：虽然 4 个教程在副本中可读且 user_version 升级成功，但未在默认数据目录上实际启动新版；首次由用户打开时仍会照常迁移，建议用户知悉。不是全新 Windows 账户/VM 验收。
3. **“常用操作都录”不是“所有输入都录”**：鼠标移动/悬停、中键/侧键、触摸/手写、输入法组词过程、远程桌面或无法读取的控件不保证；OCR 辅助未纳入本轮。被密码框/不可读控件保护的内容不保存明文。
4. **独立窗口切换**依赖轮询 + 稳定停留（约 0.35 s 检测间隔、0.5 s 停留）；极短暂切换（如 Alt+Tab 快速来回）可能被合并或忽略，这是为减少冗余步骤的取舍。时间阈值集中在 `src/shared/constants.ts`。
5. **操作前/后帧**会多占磁盘（每个操作最多多一张截图），默认保留前帧，可在开始录制页关闭；右键/拖拽/滚轮/按键的截图时机依赖界面稳定探测（上限约 1.2 s），对持续动画界面只保证不无限等待，不保证像素级精确稳定。
6. **HUD 拖动**改为 IPC 定位而非系统拖动区，因此仅支持用胶囊左侧拖动点拖动；非聚焦窗口下的悬停展开依赖 Chromium 的鼠标事件，在极端多屏/远程桌面下未验证。在全屏独占游戏等特殊窗口上可能不可见（未验收）。
7. **视觉改版**未引入新设计系统/组件库，沿用自定义 CSS；主窗最小宽度为 1024 px，但未在 1024 px 最小宽度及不同 DPI 下逐项走查，超长标题/文案未做逐像素检查；深色模式未实现（按要求白底深色字与深色侧栏）。
8. **未重跑的事**：安装版上的主 E2E 与 AI E2E 未单独运行（主 E2E 与 AI E2E 用开发版，录制/导出/彩排在安装版运行）；真实外部 AI 供应商仍未验收；多显示器、长时录制、崩溃恢复未验证。
9. **证据脱敏**：录制增强 E2E 的完整桌面截图（含用户桌面窗口与个人内容）只保留在本地 `_work/` 与 `.gitignore` 忽略的 `tests/e2e-artifacts/`，不提交到公开仓库；本目录只提交纯应用界面截图、HUD 小图、脱敏日志与结果 JSON。

## 6. 证据索引与复现

- 界面证据（均只含应用窗口）：`docs/evidence/iter-4/ui/01-library-empty.png`、`02-library-loaded.png`、`03-record-prepare.png`、`04-ai-assistant.png`、`05-exports-empty.png`、`06-settings.png`、`07-hud-collapsed.png`、`08-hud-expanded.png`；导出对话框与有数据的导出记录页：`docs/evidence/iter-4/exports/export-03-export-done.png`、`export-04-exports-page.png`。
- 彩排结果：`docs/evidence/iter-4/rehearsal/{packaged,installed}-rehearsal-result.json`（42/42、指标、环境与步骤快照）。
- 日志：`docs/evidence/iter-4/logs/`（主/AI/录制/导出 E2E、验证构建与打包日志；录制 E2E 的完整截图按脱敏原则不放入仓库）。
- 复现命令（在 `windowrecipe/` 下，先 `$env:ELECTRON_RUN_AS_NODE = $null`）：

```powershell
npm run verify
npm test
npm run test:e2e
npm run test:e2e:ai
npm run test:e2e:recording
npm run test:e2e:export
# 打包版 / 安装版（可选）
$env:WR_E2E_EXE = "D:\个人作品\windowrecipe\release\win-unpacked\WindowRecipe.exe"
$env:WR_E2E_OUT = "D:\个人作品\windowrecipe\_work\iter4-packaged-recording"
npm run test:e2e:recording
$env:WR_REHEARSAL_EXE = "D:\个人作品\windowrecipe\release\win-unpacked\WindowRecipe.exe"
$env:WR_REHEARSAL_ALT_HOTKEYS = "1"
$env:WR_REHEARSAL_EVID = "docs/evidence/iter-4/rehearsal"
npm run test:rehearsal
```

- 安装版 E2E/彩排时把 `WR_E2E_EXE` / `WR_REHEARSAL_EXE` 指向 `C:\Users\<用户名>\AppData\Local\Programs\WindowRecipe\WindowRecipe.exe`，并使用独立的 `WR_E2E_OUT`/`WR_REHEARSAL_EVID`；E2E 会自行使用临时数据目录，不会改动 `%APPDATA%\windowrecipe`。

## 7. 遗留事项

- 作者本人 3 分钟演示视频与 5 分钟口述彩排（脚本已备）、最终作品说明文档与 AI 使用说明定稿。
- 全新 Windows 测试账户/虚拟机或第二台机器验收；真实外部 AI 供应商验收。
- 多显示器/不同缩放、长时录制稳定性、真实密码框遮罩、崩溃恢复；新增采集类型在第三方应用（Office、浏览器、IDE）中的控件名可读性与描述质量需继续实机打磨（名称读不到时仍回落为“目标区域/控件”类通用描述）。
- 本轮改动已提交并打附注标签 `iter-4-recording-ui` 推送至 `origin/main`（见 README 与 Git 历史）。


## 8. 2026-12-18 补充：品牌图标更新与重新打包

- 用户反馈旧图标仍是墨绿色底，与新品牌色不一致。按迭代四深蓝黑/白主题重绘：`resources/icon.png` 改为 512×512 深蓝黑 `#131926` 渐变底（`#212F52 → #131926 → #0A0E18`）+ 右上靛蓝光晕 + 白色圆头 W + 蓝紫色录制点 `#6884FF`；`tray.png`（32×32）与 `tray@1.5x.png`（48×48）使用加粗 W 与小边距版本，深浅任务栏下均可辨认，不再使用旧墨绿色与橙色。
- 新资源 SHA-256：`icon.png` `A7D0F472A083344E15D9A8464833634E24D2FFD2BA0F3012B06287CBE5FB494C`（68,580 字节）、`tray.png` `69FA05084FB5CCFD530E5E4272886706ABD55D8DC4300C2F49EFC3D51121CC62`（2,195 字节）、`tray@1.5x.png` `4880489AB51D915C75B7187C28F91EB4282F9D3184A05343937BD84A6760F697`（3,552 字节）。设计预览、安装版 exe 提取图标与说明见 `docs/evidence/iter-4/icon/README.md`。
- 重新执行 `npm run package`（日志 `docs/evidence/iter-4/logs/icon-repackage-20261218.log`）：成功生成**新安装包** `release/WindowRecipe-1.0.0-x64-setup.exe`，**128,817,153 字节**，生成于 **2026-12-18 20:06:49**（本地），SHA-256 **`9A564FED372034844E4BFE6F9E52E71A707812F39314D99EA5E1C1F03BEEB8A5`**。`resources/UiaHelper.exe` 随构建重新编译，哈希变为 `24C3D78D0ED53BDC3820A010EB3FCB7345719EF89985597FC24E8A8A1BE82036`（11,264 字节，源码未改，仅 PE 时间戳变化）；`release/win-unpacked/WindowRecipe.exe` 为 240,883,200 字节，SHA-256 `88F8455C66B286BC77C6CFD056A8C3AA8EC16FC670C58F2BF606144E5D0789D2`。
- 覆盖安装：先关闭用户正在运行的旧安装版进程（5 个），静默运行新安装包 `/S` 退出码 0；安装到 `C:\Users\王骐\AppData\Local\Programs\WindowRecipe`。安装版 `resources/icon.png`、`tray.png`、`tray@1.5x.png`、`UiaHelper.exe` 与主 exe 哈希均与打包版一致；从安装版 exe 提取的 32×32 图标经查看已为新深蓝黑 W + 蓝紫点图标。Windows 图标缓存可能仍显示旧图，可通过重启资源管理器或重新固定快捷方式刷新。用户数据目录未改动。
- 验证口径：本次未修改应用功能源码，未重跑单测/E2E/彩排；§3、§4、§5 的 105 单测、35 录制 E2E、41 导出 E2E、42 彩排等结果均来自 2026-12-17 的迭代四功能构建。图标变更通过重新打包、资源哈希、安装版覆盖安装及从 exe 提取图标确认。前一版迭代四功能包（128,674,795 字节，SHA-256 `D1BDC7D9EF680E090DDED1D3F74ADB06FBF521F7A9518A069430C02128EE4A7A`）的记录保留于 §4 作为历史。
