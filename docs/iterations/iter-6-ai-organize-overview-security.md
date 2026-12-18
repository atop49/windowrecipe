# 迭代六记录：AI 整理建议、质量概览、安全与隐私页、视觉模型默认关闭

> 日期：2026-12-18。范围：在迭代五“AI 帮检查”的基础上，落地此前获批但未实现的 A1（AI 教程级整理建议）、A2（本地质量 / AI 使用概览）、A3（权限与安全说明文档 + 应用内页面），并把 B1（可选多模态截图理解）改为**默认关闭、显式开启并逐次同意后才发送截图**。C（Agent 工具调用）、真实外部 AI 验收、真实用户试用与 3 分钟视频仍暂缓。

## 1. 背景与目标

- 迭代五已交付只读“AI 帮检查”，但视觉截图能力当时默认随配置即可用；本次将其收口为两层显式门槛，降低误传截图的隐私风险。
- A1 希望 AI 不只改写单步文案，还能从**整篇教程结构**给出合并、拆分、补全建议，但最终由人逐条确认，不能自动改教程。
- A2 希望作者和评审不打开数据库也能看到教程质量、AI 使用与导出情况；且只读、本地计算、不发起网络请求。
- A3 需要一份与实现、应用内页面一致的隐私安全说明，便于课程答辩与用户了解数据边界。

## 2. 实现内容

### 2.1 数据与契约

- `src/shared/types.ts`：`AiSettingsView/Patch` 增加 `visionEnabled`；新增 `AiOrganizeSuggestion/Result/Input/Apply*`、`QualityOverview` 类型；`AiRunRecord.kind` 增加 `review`、`organize`；新增 IPC `AI_ORGANIZE`、`OVERVIEW_GET` 及对应 `WindowRecipeApi` 方法。
- `src/main/db/migrations.ts`：新增 **v5 `ai_run_review_organize_kinds`**，重建 `ai_runs` 表使 `kind IN ('draft','cover','review','organize')`；旧数据自动迁移。
- `src/main/db/aiRunRepository.ts`：支持新 kind 与统计查询（用于质量概览）。

### 2.2 A1 AI 整理建议（`src/main/services/ai/aiOrganize.ts`、`AiOrganizeDialog.tsx`）

- 入口：编辑器顶部“AI 整理建议”。**只发送当前有效步骤的标题、描述、动作摘要与教程标题/简介**（窗口标题默认不发送、可在设置中开启；不含截图、格式、标注、批注）。要求 AI 已启用并配置文本模型，最多返回 6 条建议（可重复一次格式修复）。
- 三类建议：
  - `merge`：合并两个相邻步骤（AI 给出合并后的标题、描述、理由、置信度）；
  - `split`：拆分一个步骤为前后两段（AI 给出两段标题与描述）；
  - `complete`：在末尾补充一个缺失步骤（AI 给出标题、描述）。
- 每张建议卡显示类型、置信度、理由、涉及步骤，以及建议产生的标题/描述；“应用这条建议”需**二次确认**，“忽略这条”仅隐藏建议；“重新生成”重新请求模型。AI 只给出建议，**生成请求不写任何教程/步骤数据**，只写一条 `ai_runs(kind='organize')`。
- 应用由主进程 IPC `ai.applyOrganize` 执行，逐条校验建议 ID 与步骤快照：若目标步骤 `revision` 已变化、已删除或不再相邻，则拒绝且不写入；所有数据库变更在事务内完成并归档受影响步骤的旧版本（`step_revisions`）。
  - 合并：保留主步骤截图与标注，文字改为合并结果，步骤标记为 `edited`、敏感自查回到 `unchecked`；次步骤软删除并记录 `mergedIntoStepId`。
  - 拆分：原步骤保留截图并更新为第一段文字，新步骤紧随其后、无截图（待补图）；两步均为 `edited`、`unchecked`。
  - 补全：在末尾追加无截图的 `edited`、`unchecked` 步骤。
- 已知限制：新版拆分出的后继步骤和补全步骤没有截图，导出预检会提示“缺少截图”；合并/拆分建议的标题与描述由模型生成，可能不完全符合你的期望，可在应用前人工阅读或忽略后手动编辑。

### 2.3 A2 本地质量概览（`src/main/services/overviewService.ts`、`OverviewPage.tsx`）

- 侧栏新增“质量概览”（`/overview`），只读统计本地数据库，无网络请求：
  - 教程质量：未删除教程数、回收站数、步骤总数、草稿/已编辑/已确认数量、确认率与“整篇就绪”数；
  - 待处理项：敏感信息未自查、缺少截图、尚未确认的步骤数（与导出预检同口径，提示同一流程可能同时缺多项）；
  - AI 使用情况：运行总次数、成功/失败/取消数、成功率、平均耗时、各 kind 分布与最近运行（含模型、错误码，不含 Key/提示词/正文）；
  - 导出记录：任务总数、完成/失败/取消、PDF/HTML/Markdown 分布。
- 页面提供“刷新数据”按钮，每次从数据库重新计算；统计数字是只读诊断信息，不替代导出前的确定性预检。

### 2.4 A3 权限与安全说明（`docs/security-privacy.md`、`SecurityPage.tsx`）

- 应用内新增“安全与隐私”页（`/security`），与仓库 `docs/security-privacy.md` 使用同一版本口径（security-v1），分七节：核心原则、数据与存储、权限与采集范围、AI 与网络传输、人工决定与可逆性、已知边界与注意事项、文档同步与反馈。
- 页面明确逐项列出：哪些数据存本机、哪些权限未申请、哪些 AI 场景发送什么/不发送什么、视觉截图的两个开关（视觉模型启用 + 逐次勾选授权）、初稿/检查/整理均不可静默覆盖人工内容、可逆性边界。
- 修正：AI 帮检查现在会写一条 `ai_runs(kind='review')` 元数据记录（用于概览统计），但不修改任何教程/步骤内容；旧版 README 与设置页中“检查不写 ai_runs”的表述已更新为“只写运行元数据，不保存提示词/正文/结果”。

### 2.5 B1 视觉模型默认关闭（`aiSettingsService.ts`、`aiReview.ts`、`SettingsPage.tsx`、`AiReviewDialog.tsx`）

- 新增独立开关 `visionEnabled`（默认 `false`），在“AI 助手”页“视觉模型（用于图文一致性检查）”卡片中通过复选框“启用视觉模型（用于 AI 帮检查的图文核对）”开启并保存；仅填写视觉 Base URL/模型/Key 不会自动触发截图发送。
- 主进程在 AI 帮检查时依次检查：AI 是否启用 → 文本模型是否可用（不可用则整次检查不可用并零请求）→ 视觉模型是否**已启用且配置完整** → 用户本次是否勾选“允许发送本次检查范围的截图给视觉模型（可选）”。任何一项不满足时 C 图文一致性显示“未检查”及具体原因，不发送图片、不阻断文本检查。
- 每次打开弹窗授权默认不勾选；未启用视觉模型时授权复选框置灰并显示说明；视觉模型仍使用独立 Base URL/模型/Key（safeStorage 加密）。
- AI 帮检查提示词同步增强：要求结合教程上下文，区分文字依据/图片依据/推断，截图存在分屏/多窗口时只判断可见部分并明确标注不确定，不把看不到的内容说成错误；结果布局修复避免遮挡。
- 只读保证保持不变：不修改教程、步骤、标注、状态、revision；无“一键修复”；完整检查结果仅存在于弹窗内存，关闭即清空；`ai_runs` 只记录运行元数据（kind=review、步数、耗时、错误码等），用于概览统计。

## 3. 验证结果（2026-12-18）

### 3.1 单元测试与静态检查

- `npm run format`、`npm run format:check`、`npm run verify` 通过：typecheck、ESLint、**10 个测试文件 122 项单测**、生产构建。
- 新增 `tests/unit/aiOrganize.test.ts`（建议解析/校验、合并/拆分/补全应用、revision 冲突拒绝不写入、无 AI 可用/失败降级）、`tests/unit/overviewService.test.ts`（只读统计口径，含 AI 成功/失败/取消与导出状态分布）；`aiReview.test.ts` 增加视觉模型未启用时 C 未检查且不调用视觉请求、启用并授权后才发送图片等断言。

### 3.2 端到端（开发版）

| 套件 | 结果 | 说明 |
| --- | --- | --- |
| 主 E2E（`test:e2e`） | 42 项通过 | 既有功能回归 |
| AI E2E（`test:e2e:ai`） | 25 项通过 | 初稿/回退/并发/取消回归 |
| 导出 E2E（`test:e2e:export`） | 41 项通过 | 预检/导出/独立导出记录页回归 |
| 录制增强 E2E（`test:e2e:recording`） | 35 项通过 | 录制/双帧/HUD/点击过滤回归 |
| AI 帮检查 E2E（`test:e2e:review`） | 36 项通过 | 新增视觉默认关闭、启用并授权后图片请求、review 元数据计数断言 |
| **AI 整理 E2E（`test:e2e:organize`，新增）** | **28 项通过** | 隔离数据 + 本地 mock OpenAI 服务（文本）；验证建议只生成不改教程、忽略/取消/确认应用、拆分（原步骤保留截图、新步骤无图待自查、归档可回滚）、补全追加、两次整理记录、应用本身不调用 AI、质量概览统计与只读刷新、安全隐私页七节、0 页面错误 |

- 说明：自动化验证了详情与产物；渲染结构、文案与接口行为以代码和产物为准。

### 3.3 打包版与安装版复核

- `npm run package` 成功：安装包 `release/WindowRecipe-1.0.0-x64-setup.exe`，**128,841,500 字节**，生成时间 2026-12-18 21:31:13，SHA-256 **`FC8D241747E9E5FD798815F56875E677B58D32190156618258E0C85384C0D782`**；`win-unpacked/WindowRecipe.exe` SHA-256 `E3FDEAECBD3BEFFD81672E1BDD39DA242022311EBB6EB9B436B5A6341E8084DF`；`UiaHelper.exe` SHA-256 `0D90E9C2B64272E6C73DE064B2A53BDEFDAA0C2DE00D773FB0B7E3E9C9FC1D31`。
- 以 `/S` 静默覆盖安装到本机后核对：安装目录 `WindowRecipe.exe`、`UiaHelper.exe` 哈希与打包目录一致；安装版上六套 E2E 全部通过：**42 / 25 / 41 / 35 / 36 / 28** 项断言；安装版彩排 **42/42**（31,048 ms；热键 23/24/24/63 ms；录制中内存均值 632 MB、CPU 折算整机约 0.4%；空闲 740.6 MB）。
- 打包版上六套 E2E 全部通过（42 / 25 / 41 / 35 / 36 / 28），打包版彩排 **42/42**（31,533 ms；热键 38/28/20/65 ms；内存均值 623.5 MB、CPU 折算整机约 0.8%；空闲 684 MB）。
- 打包版彩排调试发现：测试靶机的输入框在部分运行中可访问名称不稳定，导致输入步骤 `inputSummary` 读到空/已编辑。修复仅涉及测试靶机 `tests/e2e/fixtures/input-target/main.js`（启动时 `app.commandLine.appendSwitch('force-renderer-accessibility')`）与彩排脚本轮询等待，不修改应用业务代码；修复后打包版与安装版均通过。
- 本机在安装版复核期间所有自动化均使用临时/隔离数据目录；真实 `%APPDATA%\windowrecipe` 未被自动化改写（v4→v5 迁移由首次手动启动时自动完成；迁移 SQL 仅重建 `ai_runs` 扩展 kind 约束，未改其他表）。

### 3.4 验证中发现并修复的问题（均属测试/文案层）

- 首轮整理 E2E 断言页脚文字位于弹窗 `data-testid` 之外，改为检查页面文本；概览初始期望把 3 个已编辑/2 个草稿数写反，按实际业务规则（拆分/补全产生已编辑步骤）修正；等待弹窗动画结束后再截图。
- 安全与隐私页初版卡片宽度未占满，表格在窄列被截断；给数据表与 AI 传输表所在卡片加 `security-card-wide` 跨列样式，已验证视觉完整。
- 同批文档把“默认无远程地址”修正为“默认填入 DeepSeek 官方地址、可改为任意 OpenAI 兼容服务”；删除“整理建议最多 30 步/14 天”的错误描述（实际发送全部未删除步骤摘要，最多 6 条建议）；AI 帮检查写 `ai_runs` 元数据的事实已同步到页面、README 与隐私文档。
- 视觉提示词与评审说明同步强化（分屏/多窗口只判断可见部分；未检查原因明确）；`visionEnabled` 开关保存后必须重新读取视图，旧 E2E 在启用后需等待配置刷新——相关测试已更新。

## 4. 证据索引

- `docs/evidence/iter-6/ui/`：`organize-01-suggestions.png`、`organize-02-split-applied.png`、`organize-03-editor-after-apply.png`、`organize-04-overview.png`、`organize-05-security.png`、`review-00-ai-settings-vision.png`、`review-01-text-only-result.png`、`review-02-vision-step-result.png`、`review-03-unavailable.png`（应用界面截图，不含桌面内容）。
- `docs/evidence/iter-6/e2e/`：`final-verify.log`、`final-packaged-run-e2e-{ai,export,recording,review,organize}.log`、`organize-e2e-final.log`、`installed-{main,ai,export,recording,review,organize,rehearsal}.log`。
- `docs/evidence/iter-6/rehearsal/`：`packaged-rehearsal-result.json`、`installed-rehearsal-result.json`。
- 安全与隐私文档：`docs/security-privacy.md`。

## 5. 如何体验本轮功能

1. 打开左侧“AI 助手”：在“视觉模型（用于图文一致性检查）”卡片勾选“启用视觉模型…”，填 Base URL/模型/Key（需支持图片输入与 JSON 输出），保存并“测试视觉连接”；若没有视觉模型，保持关闭即可，AI 帮检查仍可做文字审校。
2. 打开任意教程（建议先加载示例或录制一段），点击编辑器顶部“AI 帮检查”：不勾选授权时只做文字检查，C 图文一致性显示“未检查”；勾选授权后做当前范围（整篇/仅当前步骤）的截图核对；观察四维度覆盖卡、证据类型与“定位步骤”。
3. 点击编辑器顶部“AI 整理建议”：查看合并/拆分/补全建议 → 对某条建议点“应用这条建议”并二次确认，或“忽略这条”/“重新生成”；观察步骤数、待补图状态、归档版本与历史回滚。
4. 打开左侧“质量概览”：查看教程质量、待处理项、AI 使用情况与导出记录，点“刷新数据”确认只读刷新；打开“安全与隐私”查看七节权限说明。
5. 首次用新安装包打开旧数据目录时数据库会自动迁移到 v5（仅重建 `ai_runs` 增补 `review`/`organize` 任务类型）；如遇异常请先备份 `%APPDATA%\windowrecipe`。

## 6. 取舍、偏差与未验证边界

- **A1 应用是事务性结构操作而不是直接改写步骤**：AI 建议中的新文字由人工确认后写入；旧版本归档但**已确认步骤在应用建议后变为「已编辑」需重新确认**；合并会软删除次步骤（`mergedIntoStepId`），拆分/补全步骤默认没有截图与标注，必须人工补图。AI 不替人决定最终结构。
- **A2 只读、不实时推送**：打开页面或手动刷新时重新统计；不统计尚未保存的编辑器草稿；AI 耗时与成功率来自 `ai_runs`，仅包含通过应用发起的调用（mock/真实）。
- **A3 文档与应用同版本维护**：若后续新增 AI 请求类型或修改权限，必须同步更新 `docs/security-privacy.md` 与安全页；本项目不是法律意见。
- **B1 默认关闭**：视觉模型需要用户显式开启并配置专用 Key；即使开启，每次检查仍需单独勾选同意发送截图；截图在本地烘焙（含标注与马赛克）后发送操作后帧 PNG，每次最多 15 张、仅支持单张图像理解，不解决分屏/多窗口完整性；**真实外部视觉/文本模型仍未验收**，自动化全部是本地 mock。
- **未完成项（沿用）**：作者本人 5 分钟口述彩排与 3 分钟演示视频、作品说明文档/AI 使用说明定稿、全新 Windows 测试账户/VM 验收；本轮未做 OCR、未实现 C（Agent 工具调用）与 P1 项。
- **测试资源提示**：本机默认 3 个热键可能被旧版运行实例占用，彩排使用备用热键 `WR_REHEARSAL_ALT_HOTKEYS=1`；安装版 E2E 需先退出旧实例或由脚本处理。

## 7. 复现命令

```powershell
cd D:\个人作品\windowrecipe
$env:ELECTRON_RUN_AS_NODE = $null
npm run format:check
npm run verify
npm run test:e2e
npm run test:e2e:ai
npm run test:e2e:export
npm run test:e2e:recording
npm run test:e2e:review
npm run test:e2e:organize   # 新增：整理建议 / 概览 / 安全隐私页

# 打包版或安装版（示例：安装版）
$env:WR_E2E_EXE = "$env:LOCALAPPDATA\Programs\WindowRecipe\WindowRecipe.exe"
$env:WR_E2E_OUT = "D:\个人作品\windowrecipe\_work\i6-installed\e2e"
$env:WR_REHEARSAL_EXE = $env:WR_E2E_EXE
$env:WR_REHEARSAL_ALT_HOTKEYS = "1"
$env:WR_REHEARSAL_EVID = "D:\个人作品\windowrecipe\_work\i6-installed\rehearsal"
node tests/e2e/run-e2e-review.mjs
node tests/e2e/run-e2e-organize.mjs
node tests/rehearsal/m1.mjs
```

## 8. 遗留事项

- 真实外部 AI（文本/视觉）验收、作者本人录屏口述、最终五件套中的视频与作品说明文档定稿仍待作者完成；
- 提交与标签：见本次收尾提交（`iter-6-ai-organize-overview-security`）与 `git log` / GitHub tags；
- 旧方案中未实现的 C（受控 Agent 工具调用）与 P1 项（OCR 辅助、诊断包、自动备份）保持未实现，不计入交付能力。
