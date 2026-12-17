# 迭代二记录：编辑器、图片标注、状态机与 AI 初稿

> 日期：2026-12-17。基线：迭代一收尾提交 `a3c07e9`（`main`）。本迭代在同一个仓库中以一次功能提交收尾，附注标签 `iter-2-editor-ai` 指向该收尾提交。

## 1. 范围与完成状态

| 工作包 | 目标 | 状态 | 说明 |
| --- | --- | --- | --- |
| A 富文本编辑器 | Tiptap 编辑器、受控 JSON 保存、工具栏、批注 | 完成 | `RichTextEditor.tsx`、`EditorPage.tsx`；支持加粗、颜色、背景高亮、批注锚点、撤销/重做、纯文本粘贴 |
| B 图片标注编辑器 | Konva 画布：划线、箭头、矩形、文字、马赛克 | 完成 | `AnnotationEditor.tsx` + 共享渲染纯函数 `shared/render/annotation.ts`；支持拖动/缩放、锁定、删除、马赛克不透明块，坐标以原图像素存储；150% DPI 下验证 |
| C 步骤结构操作 | 拖拽/按钮排序、合并、拆分、删除/撤销、替换截图 | 完成 | `StepService` 主进程校验；排序只改 `order_index`，不改确认状态；UI 按钮与拖拽均可 |
| D 步骤状态机与敏感自查 | `ai_draft → edited → confirmed`、确认门禁、历史版本/回滚、冲突处理 | 完成 | 共享纯函数 `stateMachine.ts` + `StepService`；确认门禁由主进程重验；每次保存归档到 `step_revisions`；自动保存队列带冲突提示 |
| E AI 设置、安全存储与客户端 | Base URL/模型/Key 配置、Key 加密、连接测试、超时/重试/熔断、错误映射 | 完成 | `safeKey.ts`、`aiClient.ts`、`aiSettingsService.ts`；`safeStorage` 加密 Key，不返明文；OpenAI 兼容 Chat Completions；单测 11 项 |
| F AI 初稿流水线与人工保护 | 后台批量生成、条件写回、封面、重新生成、取消、回退、运行记录 | 完成 | `aiDraftService.ts`、`aiRunRepository.ts`、迁移 v3；AI E2E 开发版/打包版各 25/25；与人工编辑并发不覆盖人工内容 |
| G 导出前预检 + 导出 | 确定性预检、PDF/HTML/Markdown、烘焙 | **未开始（调整至迭代三）** | 迭代一计划表曾把导出/预检列入迭代二；本轮优先保证编辑器/AI 质量与可验证性，按 README 与迭代一口径把它留到迭代三；最终完成度表必须如实写“未开始” |
| H 验证与文档 | 单测、E2E、AI E2E、彩排、打包、文档、Git | 完成（有边界） | 见 §4、§5、§6；5 分钟人工口述彩排、全新 Windows 账户/VM、真实外部 AI 供应商仍未验收 |

**结论**：迭代二的核心闭环（录制→本地模板草稿立即打开→AI 后台写出中文初稿或回退→人工用富文本/标注/步骤操作精修→敏感自查→确认→版本回滚；AI 不覆盖人工内容）已实现并通过自动化验证；产品整体仍未完成，迭代三继续导出、预检与最终交付物。

## 2. 交付内容

### 2.1 主进程

- **数据库迁移 v2/v3**：`steps.confirmed_at`、`step_revisions` 的 `rollback` 原因；`ai_runs` 扩充为可记录 `draft/cover/regenerate` 与完整状态、步数统计列。`stepRepository.ts` 重写（条件更新、归档、确认、敏感状态、排序、回滚、软删除/恢复等）；新增 `aiRunRepository.ts`；`tutorialRepository` 增加标题/简介来源与 AI 封面更新；`tutorialService.updateSummary`。
- **`src/shared/rules/stateMachine.ts`、`stepOperations.ts`、`richTextOps.ts`**：纯函数状态迁移/门禁/冲突判断、正文纯文本检查、批注一致性检查、结构操作推导。`StepService` 统一校验标题长度、富文本 schema、标注 schema、评论一致性、敏感状态与 baseRevision 冲突。
- **AI 子系统 `src/main/services/ai/`**：
  - `safeKey.ts`：Key 加密/解密（主进程），系统加密不可用时拒绝保存；
  - `aiClient.ts`：URL 规范化、Chat Completions 请求、20 s 超时、最多 2 次重试（1 s/3 s 退避，遵守 Retry-After 上限）、401/403 不重试、非法 JSON 一次修复、批次预算 75 s；
  - `aiPrompts.ts`：`draft-v1` 与 `cover-v1` 严格 JSON 输出约束；
  - `aiSettingsService.ts`：AI 设置视图/更新/测试连接/清除 Key、最近 20 条运行记录；
  - `aiDraftService.ts`：后台任务（每批 ≤8 步、并发 2）、模板先行、写回守卫（事务内检查 revision/workflow_state/text_source/ai_state/纯文本）、部分失败回退、跳过人工步骤、取消、熔断、AI 重生成、封面；
  - `aiRunRepository.ts` + 迁移 v3。
- **IPC / preload**：新增 `steps.*`、`ai.*`、`settings.ai*` 与 `tutorials.updateSummary` 等通道，统一 zod 校验与 `{ ok, value | error }` 结果；`main/index.ts` 在录制停止后先创建本地模板草稿并通知界面，然后仅在“已启用 AI + 自动生成 + 有 Key”时后台启动 AI；退出时取消任务。
- **录制**：未改动核心合并/截屏/输入规则；复用了迭代一的 `RecordingController` 与原生截图链路。

### 2.2 渲染层

- `EditorPage.tsx`（重写）：标题/简介编辑；步骤栏（拖拽、上移/下移、合并、拆分、删除、撤销删除）；Tiptap 正文；批注列表；Konva 标注；敏感自查；确认本步；历史版本抽屉与回滚；重新生成本步（二次确认对话框）；AI 进度/取消/完成横幅；保存队列（600 ms 防抖、失焦即时、2 s 强制刷盘）；`VERSION_CONFLICT` 冲突条（恢复服务器/保留副本重试）。
- `RichTextEditor.tsx`：Tiptap 3.35.2，扩展/工具栏：加粗、7 色文字、8 色背景高亮、批注、撤销/重做；受控 JSON 同步；`onSelectionInfo` 提供光标位置供拆分使用。
- `AnnotationEditor.tsx`：Konva 10.14 + react-konva；选择/划线/箭头/矩形/文字/马赛克；画布手柄；锁定/删除/线宽/块大小/颜色；画布渲染与共享纯函数语义保持一致。
- `SettingsPage.tsx`：新增“AI 助手”标签及 AI 运行记录表格；Key 密码框只写不读、测试连接结果、保存/清除 Key 确认框、三个开关、隐私边界与降级说明。
- `api.ts`：统一 `ApiError`（保留 `code/message/recoverable/detail`），冲突识别更可靠；`styles.css` 新增编辑器、标注、批注、AI 设置样式约 700 行。
- `App.tsx`：编辑器顶栏文字由“教程预览”改为“教程编辑”。

## 3. 关键决定、偏差与理由

| 决定/偏差 | 理由 |
| --- | --- |
| 导出/预检后移至迭代三 | 本轮把编辑器、标注、状态机与 AI 保护做完整并做多层验证；避免为了凑范围留下半成品导出。README/完成度表已如实标“未开始”，迭代三必须补齐 |
| AI 采用 OpenAI 兼容协议 + 可配置 Base URL | 便于接入 DeepSeek 等兼容服务，也便于用本地 mock 服务做确定性 E2E；Key 不出主进程 |
| 本地模板先行、编辑器立即打开 | AI 失败/超时/断网不阻塞主流程；编辑器不等待网络 |
| “重新生成本步”是唯一覆盖人工内容入口 | 满足“AI 不能静默覆盖人工内容”：批量 AI 只写未人工修改的纯文本草稿；显式重生成需二次确认、归档旧版、失败保留原文 |
| 标题修改不改变 `text_source`，只改 `workflow_state=edited` | `text_source` 表示文本内容来源；标题单改不会让正文变成人工内容，但 `edited` 已足以让 AI 跳过。修改正文本（纯文本变化）才置 `manual` |
| 批量 AI 跳过富文本/带批注步骤 | 只替换纯文本，避免破坏格式与批注；示例步骤均有演示格式，因此示例上的批量初稿常为“无需改写”，这是保护规则而非错误 |
| 取消/全失败不生成 AI 封面 | 不产生误导性的“AI 标题/简介”；保留本地模板来源 |
| 新增迁移 v3 扩展 `ai_runs` 约束 | 计划要求的 `regenerate` 类型、`partial/fallback` 状态与步数统计需要在库记录可见 |

## 4. 验证记录（本机，2026-12-17）

### 4.1 自动化

- `npm run format`、`npm run lint`、`npm run typecheck`：通过。
- `npm test`：**5 个文件 / 74 项通过** —— `shared.test.ts` 19、`iteration2-rules.test.ts` 17、`aiClient.test.ts` 11、`db.test.ts` 7、`recording.test.ts` 20。
- `npm run verify`：通过（含生产构建与 UIA 助手编译）。
- `npm run test:e2e`：**42 项断言通过**（升级迭代一 E2E：新编辑器加载、Tiptap 加粗并持久化、敏感自查、确认门禁、版本递增、录制流程；打包版彩排另验真实热键/输入）。证据：`tests/e2e-artifacts/`。
- `npm run test:e2e:ai`：开发版 **25/25 通过**；`WR_E2E_EXE=release/win-unpacked/WindowRecipe.exe`、`WR_E2E_OUT=docs/evidence/iter-2/packaged-ai` 对打包版复跑 **25/25 通过**。覆盖三段：
  - A：AI 返回 HTTP 500 → 步骤保留本地模板、`ai_state=fallback`、封面保持模板、`ai_runs` 记 `draft/failed/AI_SERVER` 且不生成 AI 封面 → 手工重试成功 → 步骤 `ai_draft/ai/applied/revision+1`、封面 AI 化、运行记录保留失败+成功；
  - B：AI 延迟期间人工改教程标题与步骤标题 → 人工值保留，未编辑步骤由 AI 正常写入，未人工修改的教程简介由 AI 写入；`ai_runs` 请求 2 步、成功 1 步、跳过 1 步；
  - C：AI 运行中取消 → 步骤保持模板、不残留 generating、不生成 AI 封面；页面无未捕获错误（0）。
- `npm run package`：通过；`release/WindowRecipe-1.0.0-x64-setup.exe`，**128,642,811 字节**，SHA-256 `94D82DA9C96BBAFA3AA37174376317B212A2BDE8045FAEFC04A0C7BF3E5C8269`（2026-12-17 18:40:16）。

### 4.2 打包版彩排（`win-unpacked`，备用热键）

- 因用户已安装的 WindowRecipe 实例占用默认三组热键，按 `WR_REHEARSAL_ALT_HOTKEYS=1` 改用 `Control+Alt+Shift+F9/F10/F11` 注册，并通过“全局热键开始/暂停/继续/停止 → 合成点击 3 连点合并 → 点击+输入 hello world → 手动补一步 → 停止自动打开编辑器 → 教程库与回收站”全流程。
- 结果：**42/42 断言通过**，34,554 ms。热键响应：开始 60 ms / 暂停 17 ms / 继续 21 ms / 停止 38 ms；录制中内存均值 600.9 MB（3 样本 633.5/628.2/628.4 MB），CPU 原始 27/37/21（32 逻辑核折算整机约 0.9%），空闲 751.3 MB。生成教程 `tut_a4jowxiqlvr0`：3 步（连续点击合并 clickCount 3、点击+输入 `hello world`、手动步），均有真实截图。
- 证据：`docs/evidence/iter-2/rehearsal/`（`rehearsal-result.json`、`00`–`09` PNG）。新增断言确认迭代二编辑器已加载（`.ProseMirror` 正文编辑区 + 标注 canvas）。
- 说明：迭代二未重跑安装版干净默认数据目录彩排；该验收在迭代一完成（38/38，见 `docs/evidence/iter-1/clean-install/`）。新安装包与当前安装副本可能不同步（旧副本仍为迭代一），需退出旧程序后重新安装覆盖。

### 4.3 UI 半自动走查（开发版 + mock AI，CDP）

以 `_work/ui-explore.mjs`、`ui-test2b.mjs`、`ui-test2d.mjs`、`ui-test2f.mjs`、`ui-test2i.mjs` 驱动真实 Electron 窗口与隔离数据目录完成：

- 设置页 AI：保存（Key 不回显）、Base URL 自动补 `/v1` 与 `/chat/completions`、测试连接（mock 握手通过）、启用/自动生成/发送标题开关。
- 富文本：选中文字加粗、颜色、高亮、批注 → 重新打开持久化；JSON 中保存 `bold`、`textStyle color`、`highlight color`、`comment commentId`；批注条目与正文 mark 对应。
- 标注：矩形、马赛克、箭头的创建/拖动/缩放、锁定后不可选中、删除；截图坐标换算与原图一致。
- 敏感与确认：从“未检查”到“无敏感信息”确认成功 revision 不变；修改文字后状态回退 `edited`、revision+1、确认时间清空、右栏与步骤卡同步。
- 步骤操作：拆分（按正文光标位置拆分，新步骤“（续）”无截图）、合并（保留首步文本，后步截图/标注作补充）、上移/下移、删除与撤销删除（追加到末尾）、替换截图后重置敏感状态。
- 版本：历史抽屉显示归档版本，回滚后正文与来源恢复、当前版本归档为 `rollback`，revision+1。
- 重新生成本步：确认弹窗明确“替换为纯文本并归档旧版”；成功时新稿为 AI 来源 `ai_draft`；mock 返回 HTTP 500 时原文保留、出现“AI 暂不可用，当前版本未改动”提示、`ai_runs` 记 `failed`。
- AI 自动初稿：真实录制（通过 API 启动，因为已安装实例占用默认热键；合成输入点击与 `hello world`）→ 停止后立即打开编辑器并显示本地模板 → mock 900 ms 延迟下后台生成 → 教程标题/简介与 3 个步骤均变为 AI 来源；AI E2E 与 `ui-test2i` 进一步验证失败回退、重试、并发人工编辑保护与取消。

UI 脚本与截图位于 `windowrecipe/_work/`（不参与交付，已是 `.gitignore`）。

## 5. 已知限制与未验收项（必须如实披露）

1. **真实外部 AI 服务未验收**：仅使用本地 mock OpenAI 兼容服务验证协议、超时/重试/错误映射与全部保护分支；未用真实收费 Key 或真实模型做过请求。模型不遵循严格 JSON 时会走修复/回退并记 `ai_runs`，但真实供应商的速率限制与响应差异未实测。
2. **导出/预检未做**：迭代三范围；没有 PDF/HTML/Markdown 导出、烘焙或导出前确定性预检。
3. **AI 批量初稿不覆盖带格式/批注步骤**：内置示例均有演示格式，所以在示例上点击“生成 AI 初稿”可能提示没有可改写步骤；这是按计划保守处理。新录制草稿（纯文本模板）才能批量 AI 改写。
4. **仅标题改为人工，不改 `text_source`**：仅修改步骤标题时，`workflow_state=edited`、`ai_state=none`，但 `text_source` 仍保留模板/AI 来源；改正文纯文本才置 `manual`。AI 跳过由 `edited` 保证。
5. **重新生成会丢失本步当前格式/批注**：旧版本可回滚；截图与标注保持不变。
6. **现代记事本/WinUI、真实密码框、多显示器、不同缩放组合、长时录制、崩溃恢复、安装版干净数据目录（迭代二）未重新验收**；仅单屏 150% 开发机与打包版 win-unpacked 已验证。
7. **用户机器上安装的副本**：新迭代二安装包未在本轮重新安装到 `%APPDATA%` 默认环境；用户此前安装的副本可能是迭代一版本，需退出旧程序后重新运行新安装包覆盖。
8. **5 分钟人工口述彩排待作者本人执行**；全新 Windows 测试账户/VM 未验收；演示视频、AI 使用说明与最终作品说明文档待迭代三后完成。
9. **测试事故（迭代一遗留披露）**：早期录制测试误用用户已打开的记事本窗口并结束了该进程；此后只使用自建隔离靶机与临时数据目录。本次迭代未再触碰用户已有应用窗口（用户安装版仅因占用热键被检测到，未结束其进程）。

## 6. 证据与文件索引

- 迭代二记录：`docs/iterations/iter-2.md`（本文件）
- 测试报告：`docs/test-report.md`（迭代二补充见 §11）
- AI E2E（打包版）：`docs/evidence/iter-2/packaged-ai/`（`ai-01-fallback.png`、`ai-02-retry-done.png`、`ai-03-edit-during-run.png`、`ai-04-human-guard-settled.png`、`ai-05-cancelled.png`、`ai-last-run.json`）
- 打包版彩排：`docs/evidence/iter-2/rehearsal/`（`rehearsal-result.json`、`00`–`09` PNG）
- 开发版 E2E 输出：`tests/e2e-artifacts/`（`last-run.json`、`ai-last-run.json` 与截图；已 gitignore）
- 单元测试：`tests/unit/`（5 文件 74 项）
- 代码入口：`src/main/services/ai/`、`src/main/services/stepService.ts`、`src/main/db/stepRepository.ts`、`src/main/db/aiRunRepository.ts`、`src/shared/rules/`、`src/renderer/src/components/EditorPage.tsx`、`RichTextEditor.tsx`、`AnnotationEditor.tsx`、`SettingsPage.tsx`
- 安装包：`release/WindowRecipe-1.0.0-x64-setup.exe`（SHA-256 `94D82DA9C96BBAFA3AA37174376317B212A2BDE8045FAEFC04A0C7BF3E5C8269`）

## 7. Git 与后续

- 本迭代收尾提交与附注标签 **`iter-2-editor-ai`** 一起推送到公开仓库 <https://github.com/atop49/windowrecipe>。迭代一标签 `iter-1-recording` 继续指向迭代一收尾提交 `f185cc8`，历史不被改写。
- 迭代三入口建议：① 导出前确定性预检（缺截图/缺描述/未确认/未打码敏感信息的阻断与定位）与 PDF/HTML/Markdown 导出（保留文字颜色、高亮、批注与图片标注，Markdown 降级逐项确认与提示）；② 导出/预检 E2E 与人工彩排；③ 真实外部 AI 供应商冒烟与 AI 使用说明；④ 安装版干净数据目录验收、3 分钟演示视频与最终作品说明文档。
