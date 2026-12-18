# 迭代七：深蓝黑白底导出、每步多图与 AI 深度成稿

日期：2026-12-18 晚（开发机：Windows 11，WebView/Chromium 渲染；全部 AI 走本地 mock OpenAI 兼容服务）
提交：见仓库 `main` 的本次迭代提交与附注标签 `iter-7-export-multi-image-ai-deep-draft`

## 1. 背景与目标

用户批准了三项后续更新，并要求沿用既有边界（AI 只给建议、人工逐条确认、旧版归档、失败不覆盖）：

1. **导出不再是墨绿色**：PDF / HTML / Markdown 与界面统一的深蓝黑（`#131926`）+ 白底主调。
2. **每个步骤可以自己添加和删除图片**：一个步骤最多 8 张图，各自保留标注/批注；可排序、替换/删除当前图，导出逐图输出。
3. **AI 深度成稿**：AI 同时理解整篇教程上下文与当前步骤文字/事件摘要，生成更连贯、更有解释力的教程初稿；视觉模型启用且用户本次明确同意时，可观察步骤结果截图（含标注/马赛克），把截图间的界面信息写入文稿；AI 只生成建议，用户逐条确认才应用，不覆盖人工内容。

本轮不是替换现有能力：`AI 帮检查`（只读审校）、`AI 整理建议`（结构调整建议）、`AI 初稿`（批量标题/描述）与本地模板保底继续保留；新功能是新增的独立入口，不与旧功能抢写同一内容。

## 2. 交付结果速览

| 项目 | 最终结果 |
| --- | --- |
| 单元测试 | **11 个文件、128 项通过**（新增 `tests/unit/stepImages.test.ts`；导出/DB 迁移期望同步到 v6） |
| `npm run verify` | `format`、`typecheck`、`lint`、单测、`electron-vite build` 全部通过 |
| 开发版 E2E | 主 **42/42**、AI 初稿 **25/25**、导出 **45/45**、录制增强 **35/35**、AI 帮检查 **36/36**、AI 整理 **28/28**、**AI 深度成稿 + 多图 31/31** |
| 打包版（`release/win-unpacked`） | 除主 E2E 外六套全部复跑通过（AI 25、导出 45、录制 35、帮检查 36、整理 28、深度成稿 31） |
| 安装版 | 六套复跑通过；彩排 **42/42**（33,116 ms，备用热键 32/14/15/48 ms，录制中内存均值 614.4 MB、CPU 原始 35.7%≈整机 1.1%，空闲 782.7 MB） |
| 安装包 | `release/WindowRecipe-1.0.0-x64-setup.exe`：**128,853,750 字节**，2026-12-18 23:15:14 生成，SHA-256 `AFC792D694C3A6A299BD35A4FD7D382838D6619FD6A455FAC2E6D6A5ECB88DC4`；已静默覆盖安装到本机 |

> 全部 AI 测试使用隔离数据目录与本地 mock 服务；**真实外部文本/视觉模型仍未验收**。主 E2E 脚本直接启动开发 Electron，故未在安装版复跑；安装版主链路由彩排覆盖。

## 3. 数据模型与兼容（schema v6）

新增迁移 `v6 step_images_and_deep_draft`（`src/main/db/migrations.ts`）：

- 新表 `step_images(id, step_id → steps.id ON DELETE CASCADE, kind ∈ {capture, added}, file_path, width, height, sort_order, annotation_json, before_file_path, before_width, before_height, created_at)` + 索引 `idx_step_images_step(step_id, sort_order)`。
- 迁移时把每个有 `screenshot_path` 的旧步骤回填为一条 `kind='capture', sort_order=0` 的主图；旧 `screenshot_path/image_width/image_height/annotation_json` 字段继续保留并**始终与排序第一的图片同步**，旧代码、旧导出与旧测试仍可读取主图。
- `step_revisions` 增加 `images_json`（人工/应用归档时保存多图与标注快照；当前版本回滚仍只恢复标题/正文/来源，见 §10）。
- 重建 `ai_runs`：`kind` 增加 `deep_draft`，新增 `images_sent` 统计列（不记录提示词原文、截图、Key 或用户正文）。

共享层 `src/shared/schemas/stepImage.ts` 提供 `StepImage`、`MAX_STEP_IMAGES = 8`、`effectiveImages(step)`（无 `images` 字段的老测试数据回退为单图）、`syncStepImages()`（排序、同步 legacy 主图字段）与 `allStepComments()`。`StepContentPatch.imageId` 用于多图下对指定图片保存文字/批注/复核；缺省时落到当前主图，旧客户端调用保持兼容。

DB 迁移 v6 在自动化隔离目录与安装版彩排/深度测试目录验证；默认 `%APPDATA%\windowrecipe` 仍是 v5，首次手动启动新版会由迁移器迁移（已有备份建议）。

## 4. 深蓝黑白底导出

- `src/shared/rules/exportRender.ts` 的 `EXPORT_CSS` 改为白底深蓝黑：标题/正文 `#131926`，标题分隔线与表格线中性灰蓝，步骤编号徽章 `#131926`，链接/眉题强调色 `#4c64e8`，批注仍为琥珀色提示，不再包含任何墨绿（`#0F766E` / `#1D4E45` 等已移除）。
- HTML/PDF 共用同一份 HTML；HTML 仍是无脚本、无外链、严格 CSP 的自包含单文件，颜色/高亮/批注引用/图片标注/马赛克烘焙全部保留；Markdown 降级口径不变（颜色/高亮/批注锚点需勾选确认，图片标注与马赛克烘焙进 PNG），多图按顺序逐个输出。
- 多图步骤在打印时允许自然分页：`section.step.allow-break { break-inside: auto }`，`figure.screenshot`、`aside.comments` 仍保持不拆开；单图步骤仍整体尽量不跨页。修复了“整步不跨页”导致含多张大图时封面上留下大片空白的问题（PDF 第 1 页现为标题 + 第 1 步标题 + 第 1 张图，其余图片顺延到后续页）。
- 证据：`docs/evidence/iter-7/e2e/export-sample.pdf`（9 页）/`.html`/`.md`，对照渲染图 `docs/evidence/iter-7/ui/export-v7-page-1…3.png`。

## 5. 每个步骤的多图

### 5.1 数据与业务规则

- **上限**：每步最多 8 张（`MAX_STEP_IMAGES`）；添加时校验 PNG/JPEG/WebP data URL 解码成功、非动图/超限尺寸会缩放或拒绝（长边 ≤4096），单张 ≤15 MB；文件写入 `<用户数据目录>/assets/tutorials/<tutorialId>/<uuid>.png`，DB 只存相对路径与宽高。
- **上传与增删排**（`stepService.ts` + IPC）：`steps.addImage`（追加新图，设为一号活动图）、`steps.removeImage`（删除指定图及其批注并清理引用该图批注的评论 mark；删除后用新的有效图或空状态作主图）、`steps.reorderImages`（调整 sort_order 并同步主图）。三者都走同一保存语义：**任何图片变化 → 步骤回到 `edited`、`revision+1`、敏感自查回到 `unchecked`、清除 `confirmed_at`，并把旧版本归档到 `step_revisions`**。
- **标注与批注归属到图**：`annotation_json` 存在于每张图；`updateContent` 保存时带 `imageId`，批注 id 前缀 `cmt_` 仍按步骤聚合展示（`allStepComments`），确认/敏感门禁按步骤全部图片汇总有效遮罩。
- **预检与导出**：`precheck` 对步骤内每张图逐一检查缺失/不可读（`MISSING-03/04` 等给出第 N 步第 K 张的提示），敏感自查读取 `effectiveImages` 汇总图片数；导出时逐图烘焙到任务临时目录 `<jobDir>/<step序号>-<图序号>-<imageId>.png`（HTML dataURL / Markdown 资产相对路径），修复截图等操作也以当前活动图为准。
- **确认门禁**：`stepMachine` 的确认条件按有效图片列表校验（至少一张可读；`masked` 至少一张图含有效遮罩等）；步骤本身仍以标题、正文、图片/遮罩与 `baseRevision` 共同守卫。

### 5.2 编辑器 UI

- 截图区标题改为「图片与标注」：右上角「添加图片」（文件选择，`accept="image/png,image/jpeg,image/webp"`，隐藏 input `aria-label="选择要添加到本步骤的图片"`）；缩略图条显示「图 1 · 主图 / 图 2 …」，点击切换活动图；活动图下方可「前移 / 后移 / 删除此图」；删除前使用明确的浏览器确认框（“删除这张图片？对应的标注与批注会一并移除，旧版本仍保留在历史记录中。”）。
- 活动图片切换时画布和批注随之切换；每张图保留「操作后 / 操作前」帧切换（旧录制图的 before 帧仍可用）。新增的图片没有 before 帧，按钮自动隐藏。
- 文本/标注/批注保存请求带 `imageId`；自动保存防抖、2 秒最大等待、失焦刷盘与 `DB_VERSION_CONFLICT` 冲突条逻辑沿用旧实现；任何图片增删排都会触发编辑器锁定刷新、草稿脏状态与版本归档。

## 6. AI 深度成稿

### 6.1 服务端（`src/main/services/ai/aiDeepDraft.ts`）

- 入口 `AiDeepDraftService.generate(input)`：范围 `all`（全部未删除步骤，按顺序）或 `step`（当前步骤）。读取教程标题/简介、每步标题/纯文本描述/动作摘要（`context_json` 投影，不含输入原文中的敏感值，遵循“向 AI 发送窗口标题”开关）与当前正文文字。
- **视觉观察为可选第二层**：仅当 AI 设置启用 `visionEnabled`、视觉 Key 可用、本次请求 `allowScreenshots=true` 且步骤有截图时，把范围内前 8 步的**第一张结果图**（操作后帧）按导出同款烘焙逻辑生成含标注/马赛克的不透明 PNG，发往视觉模型（OpenAI 多模态 `image_url`）；视觉模型只返回对截图的观察（`observe`），不直接改文字；未勾选/未启用/无 Key/超限则只用文本，并在结果 `observation.attached` 明确说明发送了几张。
- 文本模型提示 `deep-draft-v1`：结合整本教程目标、前后步骤关系、操作摘要与截图观察，为每步生成更完整的 **标题 + 成稿正文（描述）**，以及整个教程的更好 **标题 + 简介**；还给出 `tip`（可选提示）；严格 JSON、`temperature 0.2`、70 秒超时、一次格式修复、非法输出拒绝；保留输入步骤 id，不新增/删除/改序，不返回任何非输入 id 的步骤。
- **只建议不写入**：本服务只调用模型、写 `ai_runs(kind='deep_draft', status, latency_ms, error_code, requested_steps, succeeded_steps, images_sent…)` 元数据；不更新 tutorial/steps 表。模型失败/超时/非法 JSON 记失败运行并返回错误，不修改任何内容。
- 默认隐私：**未勾选允许发送截图时，不发送任何图片**；`requestedScreenshots` 与实际 `imagesSent` 在运行记录与 UI 结果中可见。视觉模型与文本模型可共用同一接口/Key（若未单独配置视觉 Key，保存视觉模型时按设置页提示回退到文本 Key，不额外暴露 Key）。

### 6.2 界面与逐条确认（`AiDeepDraftDialog.tsx` + `EditorPage.tsx`）

- 编辑器顶部新增「AI 深度成稿」按钮（与 AI 帮检查、AI 整理建议、AI 初稿并列）；打开弹窗后默认选择**整篇教程**（无步骤时可切「仅当前步骤」），默认不勾选「允许发送本次范围的步骤截图给视觉模型（可选）」；只有视觉模型已启用且配置可用时该复选框可选，否则禁用并说明原因。
- 点击「生成深度初稿」后展示：模型名、是否发送截图/发送张数、教程标题与简介的「保留 → 建议」对照及「应用标题与简介」按钮；每个步骤一个卡片，显示当前与建议的标题/正文对照和「定位步骤」；正文较长可滚动。**只有用户逐条点击「应用此步骤」并确认（`window.confirm`）才写该步**：调用现有 `steps.update` 以当前 revision 为基线（旧文本由 `stepService` 归档为 `manual_edit`），成功后步骤 `source=manual`、`workflow=edited`、`revision+1`，保留截图/标注并清空确认状态；若确认时服务端 revision 已变化则拒绝并提示重新生成/定位，不覆盖他人或并发编辑。标题/简介应用走现有来源保护规则（仅当未被人工修改且来源允许时；应用后 `titleSource/summarySource=manual`）。应用完成后提示「旧版本保留在历史记录中，请核对后重新确认本步」。
- 失败路径：在弹窗内用错误横幅展示后端错误（超时/网络/鉴权/JSON 无效/未配置/取消），**不显示任何旧建议可被误点**，并且不修改教程；重新生成前清空上一次结果状态。`appliedIds` 防止同一步骤在一次弹窗里被建议重复覆盖/重复应用；应用后该卡按钮禁用并显示「已应用」。

### 6.3 许可与边界

- 视觉截图发送需要**双重显式条件**：设置页启用视觉模型 + 每次弹窗内勾选同意；默认关闭、默认不勾选保持不变。发送范围最多 8 步、每步只发第 1 张结果图，内容为本地烘焙后的 PNG（标注与马赛克已烘焙），不发送操作前帧、原图、标注 JSON 或截图磁盘路径。安全与隐私页/`docs/security-privacy.md` 与 AI 助手页说明已同步口径。
- 深度成稿是“建议”，不会自动改变任何文字、步骤顺序或确认状态；用户不点「应用」则教程零变化。原富文本格式/批注在应用建议正文时仍会按现有 `steps.update` 语义被纯文本替换并归档旧版（与“重新生成本步”一致）。

## 7. 测试、构建与验收

### 7.1 单元测试与静态检查

- `npm run format`、`npm run verify` 通过：typecheck（Node + Web）、ESLint、Prettier、Vitest **11 文件 128 项**、electron-vite build。
- 新增/更新：`tests/unit/stepImages.test.ts`（legacy 单图回退、`syncStepImages` 主图同步、批注聚合、HTML 多图与 `#131926/#4c64e8`、Markdown 多图相对路径）；`tests/unit/db.test.ts`（迁移 v6、8 张业务表含 `step_images`、9 个索引）；`tests/unit/export-service.test.ts`（多图烘焙与非墨绿主题期望）；其余受影响的导出/整理/检查单测同步。

### 7.2 E2E 结果

| 套件 | 命令 | 开发版 | 打包版 | 安装版 | 说明 |
| --- | --- | --- | --- | --- | --- |
| 主流程 | `npm run test:e2e` | 42/42 | — | — | 脚本直接启动开发 Electron；安装版主链路由彩排覆盖；本轮修复“截图与标注”旧标签等待 |
| AI 初稿 | `test:e2e:ai` | 25/25 | 25/25 | 25/25 | 回归通过 |
| 导出 / 预检 | `test:e2e:export` | 45/45 | 45/45 | 45/45 | 新增多图添加→回退 edited/unchecked→重新确认→HTML 9 张图、白底深蓝黑 CSS、无墨绿断言、Markdown 多图 PNG 与 PDF 样本目检 |
| 录制增强 | `test:e2e:recording` | 35/35 | 35/35 | 35/35 | 回归通过 |
| AI 帮检查 | `test:e2e:review` | 36/36 | 36/36 | 36/36 | 回归通过 |
| AI 整理建议 | `test:e2e:organize` | 28/28 | 28/28 | 28/28 | 回归通过 |
| **AI 深度成稿 + 多图** | `test:e2e:deep`（新增） | **31/31** | **31/31** | **31/31** | mock 文本/视觉服务，0 页面错误 |

`run-e2e-deep.mjs` 覆盖：默认整篇/不勾选截图 → 请求仅 1 次文本 deep 且无图，DB 前后完全不变（只建议）→ 应用标题简介（manual 来源）与步骤建议（`manual`, `edited`, `revision+1`，其余步骤不变）→ 勾选同意“仅当前步骤”发送 1 张图：视觉 observe 1 次 + 文本 deep 1 次且 `observationAttached=1`，结果含观察依据 → 服务端 500 时显示错误且不显示旧建议、不改教程 → 多图：添加后新图成为活动图、`edited/unchecked`、缩略图与 DB 一致、前移改变顺序、确认删除后恢复单图 → 重开编辑器 UI 与 DB 一致。

截图等待 450ms（弹窗淡入动画）后静态截屏；新增 6 张 `deep-01…06` 证据图。

### 7.3 打包、安装与彩排

- 打包：`npm run package` 成功，无签名证书（与历史一致）。安装包 `128,853,750` 字节、`AFC792D6…8DC4`；`win-unpacked/WindowRecipe.exe` `E68848DA…01E6`（240,883,200 字节）；`UiaHelper.exe` `B6989D51…659F`。
- 覆盖安装：以 `/S` 安装到 `C:\Users\王骐\AppData\Local\Programs\WindowRecipe`，退出码 0；安装目录 `WindowRecipe.exe`、`resources/UiaHelper.exe`、`resources/icon.png` 哈希与打包/仓库一致（图标仍为深蓝黑新版）；注册卸载项 `WindowRecipe 1.0.0`。
- 打包版与安装版六套 E2E 全部通过（日志见 `docs/evidence/iter-7/e2e/packaged/`、`installed/`）。
- 安装版彩排（`WR_REHEARSAL_EXE` 安装版、`WR_REHEARSAL_ALT_HOTKEYS=1`、隔离数据目录）：**42/42**，33,116 ms，热键开始/暂停/继续/停止 32/14/15/48 ms，录制中内存均值 614.4 MB、CPU 原始 35.7%（32 核约 1.1% 整机），空闲 782.7 MB；结果 `docs/evidence/iter-7/rehearsal-installed/rehearsal-result.json` 与日志。
- **未覆盖但不应误解的点**：深度成稿与多图 E2E 使用 mock 模型与隔离临时数据；真实外部文本/视觉模型的 JSON 遵循度、视觉理解质量、真实付费接口延迟与费用未实测；PDF 9 页样例由 Chromium 在安装版生成并经人工目检（页 1–3 渲染图）；测试没有覆盖 9+ 张上传、超大/损坏图片、并发多开编辑同一教程等极端场景（代码有上限与校验，未被本轮 E2E 逐一覆盖）。

## 8. 已知边界与未做项

1. **AI 深度成稿仍只是建议**：一次最多 8 个有图步骤发送视觉截图（更多步骤文本仍可生成，但不发图），用户必须逐条确认；未做“一键全部应用”；无自动循环生成；历史版本回滚仍只恢复标题/正文/来源，未恢复多图（与迭代二既有边界一致；`step_revisions.images_json` 已写入供后续扩展）。
2. **真实模型未验收**：mock 只验证协议、授权、失败路径与写入保护；真实模型输出可能不符合 JSON 或无观察依据，失败会明确报错且不改教程，不降级伪造结果。
3. **多图不改变录制**：录制仍每步产生 1 张捕获图（加可选 before 帧）；第 2–8 张由用户在编辑器自行添加。图片只在步骤内排序，不能跨步骤移动；删除图片会删除其标注/批注引用，旧版本归档但不提供图片级回滚 UI。
4. **导出仍为本地路径**：`exports/` 下不覆盖命名与之前一致；安装包未签名；Markdown 降级清单口径未变。
5. **历史遗留**：真人 3 分钟演示视频/5 分钟口述彩排、最终作品说明文档与 AI 使用说明、全新 Windows 账户/VM、真实密码框/多显示器/长时稳定性/断电恢复、C（Agent）与 P1 项（OCR 等）仍未完成；默认 `%APPDATA%\windowrecipe` 为 v5，首次手动启动新版会自动迁移到 v6（建议先备份）。
6. **测试与产物**：安装包/解包目录在 `release/`（不纳入 git）；`_work/` 与完整桌面截图不入库；证据为应用内截图、合成样例导出物与日志。

## 9. 证据索引

- 界面与导出图：`docs/evidence/iter-7/ui/`（开发版 deep-01…06、export-01…04、export-v7-page-1…3）、`ui-installed/`、`ui-packaged/`（同套件最终截图与导出样本）。
- 日志：`docs/evidence/iter-7/e2e/`（开发版七套日志、verify 日志、导出/深度日志）、`e2e/packaged/`、`e2e/installed/`、`rehearsal-installed.log`。
- 导出样例：`docs/evidence/iter-7/e2e/export-sample.{pdf,html,md}`（PDF 9 页、HTML 自包含白底深蓝黑、多图 Steps）。
- 打包：`docs/evidence/iter-7/package/package.log`、`package-summary.txt`。
- 复现：`npm run verify`、`npm run test:e2e:deep`、`WR_E2E_EXE=<安装版 exe> npm run test:e2e:deep`、`npm run package`；彩排环境变量见 `tests/rehearsal/m1.mjs` 顶部注释。
