# 迭代三记录：导出前确定性预检与三格式导出

> 日期：2026-12-17（18:45–19:25）　范围：迭代三（I3 的导出·预检·质量收尾功能项）　基线：迭代二标签 `iter-2-editor-ai`（`d54789e`）
>
> 状态：**导出/预检功能已实现并通过自动化验证**；新安装包已构建，但未覆盖安装到用户已安装副本，未重做干净 Windows 账户/VM 验收；**3 分钟演示视频、5 分钟人工彩排、最终五件套文档定稿仍待作者本人完成**。

## 1. 目标与范围

用户指令：“开始迭代三吧”。按 `README.md` 与 `docs/test-report.md` §11 约定的分工，本轮交付：

1. **导出前确定性预检**：缺截图/截图不可读、缺标题/描述、未确认、敏感自查未通过四类阻断；模板/回退/截图过大/AI 运行中作为警告或提示；结果可定位到步骤。
2. **PDF / HTML / Markdown 导出**：PDF 与 HTML 保留文字颜色、高亮、批注引用/内容与图片标注；Markdown 明确列出降级项并需逐项确认，图片标注与马赛克不降级。
3. **烘焙与隐私**：标注、文字、马赛克经共享渲染器烘焙进导出用 PNG，导出物不包含原始未打码截图或可编辑 canvas；HTML 单文件自包含且禁用脚本。
4. **可靠性**：服务端重新读取数据库并预检、指纹过期拦截、同一教程导出中拒绝重复启动（`VALIDATION_FAILED`）、可取消、临时文件后原子改名、不覆盖已有文件、失败清理并落库 `export_jobs`。
5. **质量交付**：单元/集成测试、导出 E2E、证据截图与示例导出、打包版验证、文档记录、提交并推送标签 `iter-3-qa-release`。

不包含：AI 模型逻辑变更、真实外部 AI 供应商验收、多显示器/长时压力/崩溃恢复、全新 Windows 账户/VM 验收、视频拍摄。

## 2. 实现内容

### 2.1 共享规则（前后端共用纯函数）

- `src/shared/rules/precheck.ts`：`evaluatePrecheck(input)` 按固定规则顺序输出阻断/警告/提示与 Markdown 降级清单，并生成 `fingerprintSource`（由主进程再做 SHA-256，绑定导出格式、教程/步骤 revision、标题/摘要/来源、富文本、标注、截图字节哈希与宽高）。规则编号：`TNE-01..03`、`MISSING-01..04`、`CONFIRM-01`、`SENS-01..03`、`WARN-01..04`；`acceptedCovers(degradations, accepted)` 校验降级确认只覆盖当前清单且无遗漏。警告/提示不阻断导出。
- `src/shared/rules/exportRender.ts`：
  - `escapeHtml`、`sanitizeExportBase`（非法字符→空格并压缩、去首尾点/空格、按 Unicode 码点截断 60、Windows 保留名兜底“未命名教程”）、`defaultExportBase`（`{安全标题}-{本地 yyyyMMdd-HHmm}`）。
  - `renderRichTextHtml`（段落、加粗、颜色、高亮 `<mark>`、批注上标 `[n]` 与文末批注框）与 `buildExportHtml`：内联 CSS、CSP `default-src 'none'; img-src data:; style-src 'unsafe-inline'`、base64 PNG、无脚本/外链；HTML 与 PDF 共用该 HTML 渲染逻辑（PDF 经 `printToPDF` 打印）。
  - `buildExportMarkdown`：标题/步骤标题、纯文本+加粗/代码、`![...](<...>)` 图片相对路径、批注引用转写为文末文字；转义按需进行，合并相邻相同 mark 的文本节点，避免过度转义破坏代码和链接。
- `src/shared/types.ts` 增加预检/导出/烘焙/进度/记录等类型与 IPC 通道；`src/shared/errors.ts` 增加 `EXP_PRECHECK_BLOCKED`、`EXP_PRECHECK_STALE`、`EXP_MD_CONFIRM_REQUIRED`、`EXP_BAKE_TIMEOUT`、`EXP_BAKE_FAILED`、`EXP_RENDER_FAILED`、`EXP_WRITE_FAILED`、`EXP_NO_SPACE`、`EXP_CANCELLED`。

### 2.2 主进程

- `src/main/services/precheckService.ts`：从数据库读取教程与步骤、检查截图存在/可读/尺寸（`readPngSize` 校验 PNG 签名、IHDR 与完整 IEND），组装 `PrecheckInput` 并计算 SHA-256 指纹；`precheck()` 返回结果供 UI 预检。
- `src/main/services/export/exportService.ts`：
  - `precheck(tutorialId, format)`：委托 `PrecheckService.collect`；`start(input)` 重新计算预检并与前端提交的指纹比对（不一致即 `EXP_PRECHECK_STALE`），再次校验 Markdown 降级确认，然后创建 `export_jobs` 记录（`pending` → 后台执行）。
  - 烘焙（`ExportBaker` 接口；15 s 超时，单任务临时图放在 `assets/baked/<jobId>/` 并在终态清理）、HTML 组装、PDF 渲染（`ExportPdfRenderer` 接口）、Markdown + 伴生 `.assets/` 写入；临时文件/目录写完后原子改名；空标题/重名/路径过长采用安全文件名与 `-2` 后缀，不覆盖旧产物；任何失败/取消清理半成品并更新记录。
  - `cancel(jobId)`、`history(tutorialId?, limit=50)`、`locateFile(jobId)`（返回路径，由 IPC 调 `shell.showItemInFolder`）、`dispose()`。同一教程正在导出时不允许再次启动（返回 `VALIDATION_FAILED`），任务经内部队列顺序执行；终态通过 `export:progress` 事件广播；`tutorials.markExported(id)` 仅成功时写 `last_export_at`。
- `src/main/db/exportJobRepository.ts` + 迁移 v3：`export_jobs` 重建 status CHECK 以允许 `cancelled`，增补仓储读写与按教程倒序索引；`src/main/paths.ts` 增加 `assets/baked`、`exports/`。
- `src/main/services/export/png.ts`：PNG 尺寸解析与 data URL 转换。
- `src/main/services/export/electronExportRuntime.ts`：
  - `ElectronBaker`：隐藏 `BrowserWindow`（独立 preload，安全设置）加载 `#/bake`，把原始截图（data URL，避免 canvas 跨协议污染）发给渲染层，按共享 `drawAnnotation` 烘焙后回传 PNG data URL，带 15 s 超时与取消。
  - `ElectronPdfRenderer`：隐藏窗口 `loadURL(data:text/html...)`/`loadFile` 后 `webContents.printToPDF`（A4、printBackground、统一页边距、页眉页脚模板、标题），返回 Buffer。
- `src/main/ipc.ts`、`src/main/index.ts`：zod 校验的 `export:precheck/start/cancel/history/locateFile` handler；启动时创建/注入 `PrecheckService`、`ExportJobRepository`、`ExportService` 并在退出时清理烘焙/打印窗口；进度广播到渲染层。

### 2.3 渲染层与预加载

- `src/renderer/src/components/ExportDialog.tsx`：模态框，含格式页签（PDF/HTML/Markdown）、重新预检、阻断/通过横幅、逐项问题列表及“定位步骤”、Markdown 降级项复选框（未确认时禁用开始按钮）、导出进度/取消、终态摘要（导出完成/失败/已取消）、“定位文件”、导出记录列表与刷新；打开/切换格式时重新预检。开始导出前会等待编辑器未保存改动保存完成，存在冲突时禁止导出。关键 `data-testid`：`export-start`、`export-ready`、`export-blocked`。
- `src/renderer/src/components/BakePage.tsx`：`#/bake` 隐藏页，读取图片与标注 JSON，复用 `src/shared/render/annotation.ts` 的绘制逻辑烘焙（马赛克为不透明色块，文字标注绘制在图内），回传 PNG。
- `src/renderer/src/components/EditorPage.tsx`：顶部增加“预检与导出”按钮并挂载对话框。
- `src/preload/index.ts`、`src/renderer/src/api.ts`：暴露/封装 `export`（precheck/start/cancel/history/locateFile/onProgress）与 `bake`（onRequest/ready/respond），统一结果与错误转换；`src/renderer/src/App.tsx` 注册 `#/bake`。
- `src/renderer/src/styles.css`：导出对话框、烘焙页、相关状态样式。

### 2.4 关键取舍与已知偏差

1. **输出位置**：统一导出到 `<用户数据目录>/exports/`（不弹另存为、不覆盖旧文件，重名自动 `-2` 后缀）；PDF/HTML 为单文件，Markdown 为 `.md` + 同名 `.assets/` 目录。相较开发方案“另存为并可确认覆盖”，这是为可测、确定且不覆盖原文件而做的取舍。
2. **Markdown 降级口径**：颜色、高亮、批注锚点属于 Markdown 版式降级，需逐项确认；批注同时转写为文末文字。**马赛克与图片标注不降级**，统一烘焙进 PNG；因此含有效马赛克的步骤不会被阻断 Markdown 导出（所有格式都不泄露已打码区域）。若最终验收口径坚持“含马赛克阻断 Markdown”，需调整规则与测试并重出导出证据。
3. **HTML 烘焙**：`<img>` 只含带标注/马赛克的 PNG base64；文字标注不会作为 HTML 文本出现，E2E 已按此断言。
4. **PDF 实现**：使用 Chromium 打印引擎（打印背景、A4、页眉页脚与页码），无法像文本格式那样对页面做结构化断言；已用文件头、页数、抽取文字/图像与人工目检结合验证。
5. **并发与失败**：同一教程同时只允许一个导出任务（再次发起返回 `VALIDATION_FAILED`），任务经队列顺序执行；取消/失败会清理临时产物并写 `cancelled`/`failed` 记录；烘焙失败可由 `ExportBaker` 接口的测试替身覆盖，真实运行时使用隐藏窗口。

## 3. 测试与验证结果

详细表格、断言与边界见 `docs/test-report.md` **§12**，此处只列结论：

- 单元测试 **97 项 / 7 个文件通过**：原 74 项保留 + 新增 `tests/unit/export-rules.test.ts`（15 项：预检规则与顺序/阻断与警告、降级发现与确认校验、文件名清理/保留名、HTML/Markdown 输出、PNG 解析） + `tests/unit/export-service.test.ts`（8 项：导出服务成功/阻断/过期/降级确认/烘焙失败/取消/记录与历史等，使用注入的假烘焙器与假 PDF 渲染器）。
- 主 E2E **42 项**、AI E2E **25 项**不回退；新增 `npm run test:e2e:export`（`tests/e2e/run-e2e-export.mjs`）**38 项断言通过**，开发版与打包版（`WR_E2E_EXE=release/win-unpacked/WindowRecipe.exe`）各 38/38，0 页面错误。
- 打包版彩排（`WR_REHEARSAL_ALT_HOTKEYS=1` 避开用户安装版占用的默认热键）**43/43 通过**，34,974 ms；本轮仅把彩排中对步骤总数的刚性断言改为“实际操作步骤 3 个”，以兼容录制开始时前台窗口不是靶机时记录的 `window_switch` 上下文步骤（该步骤有真实截图，产品行为正确）。
- `npm run package` 成功：`release/WindowRecipe-1.0.0-x64-setup.exe`，**128,663,070 字节**，2026-12-17 19:13:40，SHA-256 `EE160F240F99DAECFB9A9FA4CEF8A2DE997B4AFD0B449F55D917FEA766EE7B5E`（未签名）。
- 示例导出人工/半自动核对：PDF 8 页（973,481 字节）保留高亮/颜色/批注/标注/马赛克；HTML 1,634,452 字节（base64 截图、无脚本、CSP）；Markdown 1,916 字节 + 8 张烘焙 PNG（修过转义后重新导出）；全部位于 `docs/evidence/iter-3/examples/`，截图位于 `docs/evidence/iter-3/ui/`。

## 4. 证据索引

| 内容 | 路径 |
| --- | --- |
| 开发版导出 E2E 结果与 3 张截图 | `docs/evidence/iter-3/export-e2e/` |
| 打包版导出 E2E 结果与 3 张截图 | `docs/evidence/iter-3/packaged-export/` |
| 打包版彩排结果与 00–09 截图 | `docs/evidence/iter-3/rehearsal/` |
| UI 走查与导出对话框截图 | `docs/evidence/iter-3/ui/` |
| 示例导出（PDF、HTML、Markdown、8 张 assets PNG） | `docs/evidence/iter-3/examples/` |
| 3 分钟演示脚本（供作者录制；视频未拍） | `docs/evidence/iter-3/demo-script-3min.md` |
| 测试细节 | `docs/test-report.md` §12 |

## 5. 遗留与后续

1. 将新安装包覆盖安装到本机并复跑安装版默认数据目录验收（需用户同意退出旧实例）；目前 `release/win-unpacked` 已验收，旧安装版未动。
2. 全新 Windows 测试账户/VM/第二台机器验收仍未做（受本机 Windows 11 家庭版、非管理员、无 Windows Sandbox 限制）。
3. 3 分钟演示视频（从安装开始、完整主流程 + 一种异常处理）、5 分钟人工彩排、最终作品说明文档与 AI 使用说明定稿由作者本人完成；脚本见 `demo-script-3min.md` 与 `../evidence/iter-1/rehearsal/5min-rehearsal-script.md`。
4. 真实外部 AI 供应商、多显示器、真实密码框、长时稳定性/崩溃恢复仍未验收（沿用前两轮边界）。
5. 导出物与原始数据隔离：烘焙中间图在 `assets/baked/<jobId>/`，任务结束后清理；`exports/` 为用户成品目录，未实现旧导出自动清理（可在文件管理器中手动管理）。原始截图与数据库仍保留在用户数据目录，用于继续编辑与回滚。
6. 示例进程/数据清理：开发版 Electron 已关闭；用户已安装的 WindowRecipe 实例未动；彩排与 E2E 使用临时数据目录，打包版彩排证据已归档。
