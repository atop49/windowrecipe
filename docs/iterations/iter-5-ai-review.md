# 迭代五记录：AI 帮检查（只读审校 + 可选视觉图文核对）

> 日期：2026-12-18（用时约 20:37–21:05）　轮次：迭代五（用户反馈“AI 功能不够完善”后的增强）　基线：提交 `1884a4b`（迭代四 + 品牌图标）
>
> 状态：**功能、单测、五套 E2E、打包与安装版验收全部通过；新版已静默覆盖安装到本机。** 自动化 AI 全部使用本地 mock OpenAI 兼容服务（文本 + 视觉），未调用真实外部模型；仍需作者本人完成 3 分钟演示视频、5 分钟人工口述彩排与最终文档定稿，全新 Windows 账户/VM 与真实外部 AI 供应商仍未验收。

## 1. 背景与目标

用户反馈“AI 功能不够完善：应该是 AI 帮用户检查教程”。具体期望：

1. 能检查**整篇教程或当前一个步骤**；
2. 检查四个维度：A 事实一致性、B 步骤完整性、C 图文一致性、D 表达与可读性；
3. 每条发现写清**问题 + 依据 + 建议**，区分**文字依据 / 图片依据 / 推断（低置信）**；无法判断的明确说明，不编造结论；
4. **只帮检查，不悄悄修改**；是否修改由用户决定；
5. 用户强调的边界：**没看到图片/未看某些部分时，不能对没看的部分下定义或过度断言**；避免截图只看到分屏的一部分或流程中间一个画面就判定“图文不符/步骤缺失”。

实现选择：把 AI 检查做成**独立的只读审校**，不改动现有的 AI 初稿生成与人工保护链路；文本审校复用当前文本模型，图文核对使用**可选、默认关闭、按次授权**的独立视觉模型配置。更早讨论过的“AI 教程级结构建议”和“质量总览面板”本轮未实现，不混入本次交付。

## 2. 实现内容

### 2.1 共享类型与 IPC 契约（`src/shared/types.ts`、`src/preload/index.ts`、`src/main/ipc.ts`）

- `AiSettingsView / AiSettingsPatch` 新增独立视觉模型字段：`visionBaseUrl`、`visionModel`、`visionHasKey`（Key 只写不读）；保存/清除视觉 Key 均只传主进程。
- 新增检查相关类型：`AiReviewScope`（`tutorial | step`）、`AiReviewFocus`、`AiReviewEvidenceType`（`text | image | inference`）、`AiReviewDimension`、`AiReviewSeverity`、`AiReviewRequest`、`AiReviewFinding`、`AiReviewDimensionResult`、`AiReviewCoverage`、`AiReviewResult` 等（以源码定义为准）。
- 新增 IPC：`AI_TEST_VISION_CONNECTION`（测试视觉连接）、`AI_REVIEW`（执行检查）；preload 暴露：
  - `windowRecipe.ai.testVisionConnection()` → 实际发送一张 1×1 PNG 的 `image_url` 多模态请求验证视觉链路；
  - `windowRecipe.ai.review(request)` → 返回只读检查结果；不落库、不修改教程。

### 2.2 视觉模型配置与测试（`src/main/services/ai/aiSettingsService.ts`）

- 视觉模型与文本模型**完全独立**：可配置不同的 Base URL、模型名、API Key；Key 使用与文本 Key 相同的 `safeStorage` 加密路径存于 settings extra（密文才落盘）。
- Base URL 规范化与文本接口一致（空或含 `/v1` 均自动补全为 `/chat/completions`）；未配置视觉模型时，检查仍能只做文本审校，并明确显示“未进行图文核对”。
- 视觉连接测试只发一张最小测试图，不发送任何教程截图；失败返回可读错误原因，不影响已保存的视觉配置。

### 2.3 多模态客户端（`src/main/services/ai/aiClient.ts`）

- `ChatMessage.content` 扩展为 `string | ChatContentPart[]`：支持 `{type:'text'}` 与 `{type:'image_url', image_url:{url:'data:image/png;base64,...'}}`。
- 仍走 OpenAI 兼容 `/chat/completions`；18 s 超时、最多 2 次重试、429/5xx 等映射与错误信封沿用现有逻辑；JSON 提取与 zod 校验沿用。
- 只有视觉请求携带图片；AI 初稿请求构造仍只放文本。

### 2.4 独立只读审校服务（`src/main/services/ai/aiReview.ts`）

- **范围与上限**：整篇教程（最多 40 步；超过时返回友好错误，要求分次检查）或当前步骤。步骤按 `order_index` 排序。
- **输入快照**：教程标题/简介、步骤顺序、标题、纯文本描述、动作类型与事件摘要（点击次数、目标标签、输入摘要——密码永不保存原文）、当前截图元信息；文本审校只发送这些文本。窗口标题仅在用户已开启“向 AI 发送窗口标题”时包含。
- **文本审校**（若 AI 已启用且文本模型配置完整）：一次文本请求，要求返回只读结构化 JSON；检查 A 事实一致性、B 步骤完整性、D 表达与可读性，并输出覆盖说明。若文本模型不可用：该范围完全不发请求，返回明确的不可用原因。
- **图文核对**（仅当：用户本次勾选“允许发送截图”且视觉模型已配置完整）：
  - 每步截图 **先在本地用与导出相同的 `ElectronBaker` 烘焙标注与马赛克**（隐藏窗口 `#/bake` → shared `render/annotation.ts` → PNG），不会把未烘焙的原始私人信息发给视觉模型，也不会发送原始标注 JSON/坐标。
  - 逐张发送烘焙后的 PNG（`data:image/png;base64,...`）；一次最多核对 15 张截图，超出的步骤标记为未检查并写明原因；无截图的步骤标记为未检查。
  - 每次仅使用**操作后帧**（`step.screenshot_path`）；操作前帧文件保留在本机但不发送。
  - 视觉请求也要求结构化 JSON：核对截图可见界面与步骤描述/事件事实是否一致，并为每条问题标 `evidenceType`。vision 提示同时说明：截图可能只覆盖分屏/多显示器的一个窗口或流程中间一个瞬间，看不到的内容只能作为 `inference` 或保持不判断，不能据此断言“图文不符”或“步骤缺失”。
- **只读约束（多重保护）**：
  - 主进程 `AiReviewService` 不依赖 `StepService` / `TutorialService` 的写入方法，也不调用 `aiDraftService`；仅读取数据库与截图文件；
  - 不写 `ai_runs`、不写 `step_revisions`、不更新 `revision / workflow_state / ai_state / text_source / sensitive_review / updated_at`；不改变选中步骤、编辑器内容或草稿保存状态；
  - 检查结果只保存在当前弹窗的内存状态中，不落盘；每次打开弹窗都是新的检查；关闭弹窗不保存“上次结果”；
  - 弹窗底部固定提示“只读检查 · 不会修改任何文字、标注或状态”，没有“一键应用/自动修复”按钮。
- **降级与错误**：文本模型未就绪（AI 未启用/缺 Key/模型名）、置信度低、模型返回非法 JSON 等不会修改任何内容；模型输出经 zod 校验，不合法字段不给用户展示为确定结论；单步视觉失败只让图文核对失败并说明原因，不阻断已拿到的文本审校结果。错误统一为 `AppError` 信封。
- **提示词**：文本审校 `review-v1`；视觉审校 `vision-review-v1`。要求：
  - 结论只能是“建议核对/疑似/无法确认”等审校语气，不断言“操作未完成/功能失效”；
  - 每条发现必须带维度、严重程度（high/medium/low）、位置、问题、依据、建议、证据类型；
  - `evidenceType=image` 仅当发现直接由截图可见内容支撑；未查看截图/无法看到必须为 `inference` 或省略；低置信、上下文不足不输出；
  - 不把格式/编号类小问题升级为严重；不虚构教程中不存在的内容。

### 2.5 渲染层界面

- **AI 助手页面（`SettingsPage`，mode='ai'）**：在“AI 运行记录”上方新增“视觉模型（用于图文一致性检查）”配置卡：
  - Base URL、模型名称、API Key（只写不回显，保存后清空输入框）、状态徽标（未配置/已配置/已保存加密）；
  - 按钮：“保存视觉模型”“测试视觉连接”“清除视觉 Key”；
  - 明确说明：仅用于 AI 检查的图文核对，不参与初稿生成；不配置时仍可只做文字检查并明确显示未进行图文核对；测试连接会实际发送一张 1×1 测试图；
  - 隐私说明同步更新：“数据与隐私”卡片说明仅授权时才会向视觉模型发送检查范围步骤的烘焙截图（含标注与马赛克）；AI 初稿仍不发送截图。
- **新组件 `AiReviewDialog.tsx`**（独立弹窗，最大宽度约 720px）：
  - 范围切换：整篇教程（N 步）/ 仅当前步骤；
  - 视觉授权：每次打开默认**不勾选**“允许发送本次检查范围的截图给视觉模型（可选）”；显示视觉模型与地址；未配置时置灰且说明；
  - 检查按钮“开始检查/重新检查”：运行期间显示 spinner 并禁用重复提交；检查中可关闭（不再回写任何 UI 状态）；同一时刻只允许一个检查请求；
  - AI 不可用态（如 AI 关闭）：顶部红色提示块直接说明原因并提供“前往 AI 助手设置”链接，禁用开始按钮，不发送任何请求；
  - 结果区：
    - 头部统计：已检查 N 个步骤、所用文本/视觉模型、时间；
    - 四维度覆盖卡 A/B/C/D：每张卡显示“已检查/未检查/部分检查”徽标、说明文字与发现数；
      - 图文一致性未授权/视觉未配置/没有截图时明确写“未进行图文核对”“尚未同意发送截图给视觉模型”“没有截图可核对”等原因；
      - 视觉部分失败时写“已核对 x/y 张截图，其余未核对”，不会写成完全已检查；
    - 发现列表：按严重程度（high 优先）与步骤顺序排序；每条展示严重程度徽标、所属维度、证据类型徽标（文字依据/图片依据/推断）、步骤编号与标题、“定位步骤”按钮、问题描述、建议、折叠展开的“依据”（原文/图片依据/推断）；无问题时显示“没有发现需要修改的问题”；
    - 底部固定显示“只读检查 · 不会修改任何文字、标注或状态”，按钮“关闭”与“重新检查”；
  - 点击“定位步骤”：关闭弹窗 → 编辑器选中对应步骤并滚动到该步（不修改任何数据）；若步骤已不存在则不跳转；
  - 关闭弹窗不会改变当前保存状态/选中步骤/草稿；再次打开恢复默认范围与未勾选授权。
- **编辑器入口（`EditorPage`）**：顶部操作区新增“AI 帮检查”按钮（`data-testid="open-ai-review"`）；打开前先等待当前草稿保存完成（存在保存冲突时不打开并提示）；按钮不受步骤状态/确认状态限制（可检查任意状态教程）；AI 运行任务进行中或正在编辑步骤时禁用，避免读取到不一致快照。
- 样式：`theme.css` 新增 `.ai-review-*`、`.ai-cov-*`、`.ai-finding-*`、`.ai-scope-btn` 等；沿用深蓝黑 + 白 + 冷蓝/紫/绿/红/琥珀功能色；响应式窄屏单列；无新增第三方依赖。

### 2.6 主进程接线（`src/main/index.ts`、`src/main/ipc.ts`）

- `bootstrap` 创建共享 `ElectronBaker`，`new AiReviewService({ db, settings, paths, baker })`；`registerIpc` 增加 `aiReview` 依赖；退出时 `aiReview.dispose()` 释放进行中的请求（AbortController）。
- `AI_REVIEW` handler 做 zod 校验（教程 ID、范围、可选步骤 ID、`allowScreenshots` 布尔、可选关注点）；`AI_TEST_VISION_CONNECTION` 不需要教程数据。
- `aiSettingsService` 新增视觉设置读取/更新/清除/测试方法；文本与视觉 Key 分开存储、均不回显；`testVisionConnection` 发送最小 PNG 验证多模态链路。

## 3. 验证结果

### 3.1 验证环境与命令

- 环境同前：Windows 11 x64、150% 缩放、单屏；Electron 43.10.0、Node 24.22.1。
- 所有自动化 AI 使用本地 mock 服务（`tests/unit/aiClient.test.ts` fetch mock、`tests/e2e/run-e2e-review.mjs` 内置 HTTP server）；**没有调用真实外部模型**。

### 3.2 自动化结果（2026-12-18 最终构建）

| 测试 | 结果 | 说明 |
| --- | --- | --- |
| `npx vitest run` | **112 项 / 8 个文件通过** | 原有 105 项 + 新增 `tests/unit/aiReview.test.ts` 7 项（文本审校发现/去重/裁剪、视觉授权与未配置降级、截图未覆盖/无法判断不升级、分屏与流程意图提示词、只读保护等） |
| `npm run test:e2e:review` | **35/35**（开发版、打包版、安装版） | 自建 mock OpenAI 兼容服务 + Playwright _electron；见下 |
| `npm run test:e2e` | 42/42 | 主流程回归 |
| `npm run test:e2e:ai` | 25/25 | AI 初稿/回退/并发保护回归 |
| `npm run test:e2e:export` | 41/41 | 导出/预检/导出记录页回归 |
| `npm run test:e2e:recording` | 35/35 | 录制增强/双帧/HUD 回归 |
| `npm run test:rehearsal` | 42/42（打包版、安装版） | 打包版 35,111 ms（热键 33/28/29/68 ms、内存均值 621.3 MB、CPU 整机约 0.7%、空闲 699.6 MB）；安装版 33,827 ms（37/22/17/58 ms、613.2 MB、CPU 0.4%、空闲 686.4 MB） |
| `npm run verify` | 通过 | typecheck、lint、112 单测、生产构建；`npm run format:check`、`npm run build:uia` 另行通过 |

`test:e2e:review` 的 35 项断言覆盖：

1. 设置页保存文本模型、关闭自动初稿、不回显 Key；保存视觉模型（独立 Base URL/模型/Key）并测试视觉连接；mock 收到 1 次 `handshake` 且带 1 张测试图。
2. 打开“AI 帮检查”默认范围为整篇教程、允许发送截图默认未勾选；记录当前教程各步骤的 ID、`revision`、`workflowState`、`textSource`、`updatedAt` 与 `tutorial.updatedAt` 作为基线。
3. **只做文字检查（未授权截图）**：仅发出 1 次 `review-text` 请求，`hasImage=false`；未发出任何 `review-vision` 请求；返回 2 条发现；覆盖卡 A/B/D 已检查、C 未检查（原因“尚未同意发送截图给视觉模型”）；证据类型可区分文字依据/推断；无页面错误。
4. **只读验证**：检查完成后教程/步骤的 `revision`、`workflowState`、`textSource`、步骤数、保存状态与检查前完全一致；数据库 `ai_runs` 不增加；`windowRecipe.tutorials.get` 读回内容未变。
5. **定位步骤**：点击发现的“定位步骤”→弹窗关闭、编辑器选中对应步骤；不改变内容。
6. **视觉核对（当前步骤 + 明确勾选）**：再次打开弹窗时授权复选框恢复未勾选；选择“仅当前步骤”，勾选授权；发出 1 次 `review-text`（scope step、stepId 为该步）与 1 次 `review-vision`（模型为视觉配置 `mock-vl`、证明带 Key、`imageCount=1`、`imageUrlPrefix=data:image/png;base64,`）；结果覆盖卡 C 显示“已核对 1/1 张截图（已包含标注与马赛克的大图）”；出现 `evidenceType=image`、提示为视觉模型/截图依据的发现；再次检查只读性。
7. **AI 不可用**：设置中关闭 AI → 重新打开弹窗 → 顶部错误块说明原因、开始按钮禁用、不发送任何请求；关闭弹窗后页面仍正常。
8. 全流程 0 页面未捕获错误。

### 3.3 开发/调试中发现并修复的问题

- **E2E 首次失败**：跑 E2E 用的是过期的 `out/` 构建，设置里没有新的视觉字段 → 先 `npm run build` 再跑；之后把“改代码后需重建 out”写入验证流程。
- **mock 视觉握手识别**：视觉测试的 system prompt 与普通对话不同，mock 增加识别规则，确保握手请求返回 `{ok:true}`。
- **截图发虚**：不可用态弹窗淡入动画未结束时截图导致视觉证据发虚 → E2E 等待 450 ms 再截；不影响功能。
- **lint 失败**：`tests/e2e/run-e2e-review.mjs` 有未使用变量 `result2` → 改为直接 `await runReviewAndWait(startBtn, 1)`，随后 `npm run format` + `npm run verify` 通过。
- **TypeScript**：`EditorPage` 传入 `selectedStepId` 但组件属性名是 `selectedId` → 改为 `selectedId={selectedId}`。
- **单测夹具**：`makeStep` 缺少 `context`、`visionRuntimeConfig` 期望为 `null`、缺少 `evidenceType` 时默认推断、期望文本不一致等 → 修正夹具与期望；这些是测试问题，不是功能缺陷。
- **提示词与文案调整**：文本/视觉 prompt 增补“结合教程流程意图、分屏/多窗口截图仅覆盖部分画面、无法确认时不报”的约束；界面隐私说明改为与实现一致（AI 初稿不发送截图；只有 AI 帮检查中显式授权后才向视觉模型发送烘焙图）；`README.md` 规则 6 同步；历史迭代文档保持原文不改。

### 3.4 打包、覆盖安装与运行时校验（2026-12-18 21:00–21:04）

- `npm run package` 成功：
  - 安装包 `release/WindowRecipe-1.0.0-x64-setup.exe`：**128,826,910 字节**，生成时间 2026-12-18 21:00:26，SHA-256 `E26536B38DC4EAC6D8333CBA7C8C31A14E499882192170E8E129519117F0A5FF`；
  - `release/win-unpacked/resources/UiaHelper.exe`：SHA-256 `9B656B56126097F500D5D4899B46FBB5BAB820FE9DCE29AD0BFDA886572C4608`；
  - 安装版 exe ProductVersion/FileVersion 1.0.0.0；`release/win-unpacked/WindowRecipe.exe` SHA-256 `F707FA697FA3A998BD470D38613CA5DC9A3148B5F547225FA655EC1DE0B7F9F8`；
  - 旧迭代四安装包 `9A564F…`（128,817,153 字节，20:06:49）已被本轮新包取代（哈希与时间变更均因新增功能代码、测试与文档，不只是图标）。
- 以 `/S` 静默覆盖安装到本机 `C:\Users\王骐\AppData\Local\Programs\WindowRecipe`（退出码 0）；核对安装版 exe 与 win-unpacked 哈希一致、`resources/UiaHelper.exe` 哈希一致、图标/托盘资源哈希不变。
- 以安装版 exe（`WR_E2E_EXE` 指向安装路径）重跑全部测试：
  - 主 E2E 42/42、AI E2E 25/25、导出 E2E 41/41、录制增强 E2E 35/35、AI 帮检查 E2E 35/35；
  - 安装版彩排 42/42（见上）；
  - 日志与结果在 `docs/evidence/iter-5/logs/`、`docs/evidence/iter-5/rehearsal/`。
- 测试未修改真实默认用户数据（仍使用隔离 `WR_USER_DATA_DIR` 与临时目录），没有遗留 WindowRecipe 进程。默认用户目录未做迁移/写入（本轮无数据库迁移，schema 保持 v4；已有用户数据格式兼容）。

## 4. 证据索引

- `docs/evidence/iter-5/review/00-ai-settings-vision.png`：AI 助手页视觉模型配置卡（已保存/测试连接成功）。
- `docs/evidence/iter-5/review/01-text-only-result.png`：只做文字检查的结果（含未勾选授权、C 未检查原因）。
- `docs/evidence/iter-5/review/02-vision-step-result.png`：当前步骤 + 授权截图后的结果（含图片依据与“已核对 1/1 张截图”）。
- `docs/evidence/iter-5/review/03-unavailable.png`：AI 关闭时的不可用提示与禁用开始按钮。
- `docs/evidence/iter-5/review/review-e2e-result.json`：安装版 E2E 结果（passed=35；mockRequests=4：handshake 1 / review-text 2 / review-vision 1；errors=[]）。
- `docs/evidence/iter-5/rehearsal/{packaged,installed}-rehearsal-result.json`：彩排结果（42 项断言）。
- `docs/evidence/iter-5/logs/`：verify、开发版/打包版/安装版各套 E2E、彩排与打包日志（无 Key、无截图内容）。
- `docs/evidence/iter-5/summary.txt`：哈希、耗时与统计摘要。
- 完整桌面录制/彩排截图与 `i5-*-review` 原始产物保留在本地 `_work/`（git 忽略），不提交到公开仓库。

## 5. 如何体验

1. 打开 WindowRecipe → 左侧“AI 助手”：配置文本模型并启用 AI；如需图文核对，再在“视觉模型（用于图文一致性检查）”填写支持图片输入的 OpenAI 兼容接口、模型名、Key → “保存视觉模型” → “测试视觉连接”（会发送一张 1×1 测试图）。
2. 任选一个教程（录制得到的或加载示例）→ 编辑器顶部“AI 帮检查”。
3. 第一次先直接点“开始检查”：只做文字审校，四维度卡中图文一致性显示未检查；检查不会改动任何内容。
4. 若要核对截图：在弹窗内勾选“允许发送本次检查范围的截图给视觉模型（可选）”，选择整篇或当前步骤，再点“重新检查”。每次打开弹窗默认不勾选；视觉模型未配置时复选框置灰。
5. 看每条发现右侧的严重程度、类别、证据类型标签与“定位步骤”；需要修改时关闭弹窗，在编辑器里自行修改并保存。

## 6. 取舍、偏差与未验证边界

- **只读，不提供一键修复**：这是按用户“只帮检查，不要自动改”的明确要求做的取舍；发现问题后修改仍由用户手动完成。结果不落库，关闭即清空，因此没有“检查历史”。
- **AI 不是确定性真值**：审校结论依赖模型对事件摘要、步骤文字与（可选）截图的判断；即便提示词要求严谨，仍可能出现漏报/误报；`inference`/`无法确认` 是低置信提示，不能作为“必须修改”的依据。列表为空只表示模型未发现明显问题，不代表教程已完成全部正确性验收。
- **模型看到什么**：文本审校看到教程标题/简介、步骤标题/描述、动作与摘要（输入摘要不含密码原文；窗口标题需用户开启“向 AI 发送窗口标题”）；看不到原始截图。视觉核对看到本地烘焙后的 PNG（含标注与马赛克）以及相应步骤文字；不发送原图、标注坐标 JSON、键鼠原始事件、Key 或其他教程。分屏/多显示器场景下截图只覆盖一个瞬间/一个窗口；提示词已约束不可据此下结论，但模型仍可能误判，用户需结合上下文判断。
- **文字模型与视觉模型分开**：视觉模型只在“AI 帮检查”的图文核对与“测试视觉连接”中使用；未配置视觉模型或未授权时不会发送截图。AI 初稿、重新生成本步仍只发文字，不会因为配置了视觉模型而偷偷带图。
- **范围与配额**：整篇检查最多 40 步；视觉最多核对 15 张截图（超出标记未检查并写明原因）；无截图的步骤不做图文核对；默认只看操作后帧，操作前帧不发送。步骤过多暂时只能分次检查（无自动分批合并）。
- **无 OCR / 无本地图片识别**：C 维度完全依赖用户配置的视觉模型；模型不支持图片输入或出错时，该维度明确未完成，不会用文本推断冒充图片核对。
- **真实外部 AI 未验证**：测试仅使用本地 mock；实际供应商对多模态格式、严格 JSON、长上下文的支持可能与 mock 不同；若模型输出不合规会被拒绝并提示原因。未实现真实 OpenAI/DeepSeek/Qwen 等接口的联网自测。
- **本轮未做的历史提案**：AI 教程级结构建议（合并/拆分/补步骤建议）、质量总览面板仍未实现；本次把 B1（可选视觉核对）以更聚焦的“AI 帮检查”形式落地，且无自动改写。
- **仍需作者人工完成**：3 分钟演示视频、5 分钟人工口述彩排（脚本已备）、最终作品说明文档/AI 使用说明定稿；全新 Windows 测试账户/VM 验收、真实外部 AI 供应商实测、多显示器/长时录制稳定性仍为未验收边界。
- **数据迁移**：本轮未改数据库 schema（保持 v4）；已安装用户数据可直接使用。真实默认数据目录未被自动化改写。

## 7. 复现命令

```powershell
cd D:\个人作品\windowrecipe
$env:ELECTRON_RUN_AS_NODE = $null
npm run verify
npm run test:e2e:review
npm run test:e2e
npm run test:e2e:ai
npm run test:e2e:export
npm run test:e2e:recording
npm run package

# 打包版/安装版复核（可选）
$env:WR_E2E_EXE = "D:\个人作品\windowrecipe\release\win-unpacked\WindowRecipe.exe"
npm run test:e2e:review
$env:WR_E2E_EXE = "$env:LOCALAPPDATA\Programs\WindowRecipe\WindowRecipe.exe"
npm run test:e2e:review
```

## 8. 遗留事项

1. 在真实外部文本/视觉模型上手动走一遍“AI 帮检查”（需用户自行配置可用 Base URL/模型/Key；本次仅用本地 mock 验证协议与降级）。
2. 作者本人完成 3 分钟演示视频与 5 分钟口述彩排、最终文档定稿；全新 Windows 账户/VM 验收仍未做。
3. 需要时可继续实现早前讨论的 A1（AI 教程级结构建议）与 A2（质量总览面板）；本轮未做，不计入已交付功能。
