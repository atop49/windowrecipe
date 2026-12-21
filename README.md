# WindowRecipe

> 桌面操作捕获与 AI 图文教程制作工具 —— 把一次真实桌面操作，变成一份别人照着就能完成的图文教程。

**当前版本：1.0.0（迭代八，2026-12-21）**。迭代一至八均已完成实现并通过自动化验证；公开发仓库：<https://github.com/atop49/windowrecipe>（`main` 分支，标签 `iter-1-recording`、`iter-2-editor-ai`、`iter-3-qa-release`、`iter-4-recording-ui`、`iter-5-ai-review`、`iter-6-ai-organize-overview-security`、`iter-7-export-multi-image-ai-deep-draft`、`iter-8-builtin-ai-hub`）。

## 迭代八（当前版本）：内置 AI 服务与界面整合

- **开箱即用，无需用户配置 AI**：客户端不再要求填写 Base URL、模型名或 API Key，也不再提供“文本模型/视觉模型”的独立配置。应用只向 **WindowRecipe 内置 AI 中转**发送请求；模型厂厂商 Key（DeepSeek）只保存在服务器，客户端仅内置中转地址与应用口令。
- **中转服务**：`deploy/relay/` 提供零第三方依赖的 Python 标准库服务，部署在阿里云香港 ECS，经 Nginx + Let's Encrypt 暴露为 `https://47.86.230.101.sslip.io`。请求字段/图片/响应有白名单和大小限制，日志脱敏，不记录 Key、正文与图片。
- **AI 功能归并**：编辑器顶部只保留两个 AI 入口——
  - **AI 成稿**：选择“深度成稿”（先给出标题、简介与各步更完整的建议文案，支持可选的截图理解，逐条确认后应用并归档旧版）或“快速草稿”（后台批量改写仍为草稿、未人工编辑的纯文本文案；不发送截图）。
  - **AI 检查整理**：选择“检查问题”（只读审校事实/完整性/表达；可选图文核对）或“整理步骤”（合并/拆分/补全建议，逐条确认后应用）。
- **界面简化**：编辑器主操作区压缩为“AI 成稿 / AI 检查整理 / 历史版本 / 预检并导出 / 确认本步”；右栏只显示与当前步骤直接相关的敏感自查、教程信息与简介，不再堆叠重复说明。
- **AI 助手设置页**：仅保留内置服务状态、四个开关（启用 AI 助手、录制结束后自动生成 AI 初稿、允许 AI 理解截图、向 AI 发送窗口标题）、测试内置服务与最近 AI 运行记录。
- **隐私不变**：截图默认不上传；只有开启“允许 AI 理解截图”且每次在 AI 成稿/检查弹窗中单独勾选同意时，才会发送该范围的烘焙截图（已烘焙标注与马赛克）。AI 不修改人工编辑内容；失败/超时/未配置时保留本地模板，流程不阻塞。

> 服务器当前已部署并验证 `/healthz`、鉴权与错误降级；**真实 DeepSeek API Key 尚未配置**，因此 `/healthz` 返回 `configured: false`，AI 请求会得到 `relay_not_configured`（503）并回退为本地模板。自动化 AI 测试使用本地 mock 服务验证完整流程；真实模型效果待填入 Key 后联调。

## 核心能力

| 模块              | 说明                                                                                                                                                                                                                                                                                                                                 |
| ----------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 录制与捕获        | 全局快捷键（默认 Ctrl+Alt+R 开始/停止，可改为备用组合）；托盘常驻；录制时主窗口隐藏，右上角 HUD 胶囊可拖动/记忆位置/展开补一步、暂停、继续、停止；全局钩子过滤对应用自身窗口的点击；详细/精简两种采集模式；左键/右键、拖拽、滚轮合并、导航按键段、独立窗口切换；点击触发截图并可选保留操作前帧与操作后帧；HUD 不抢焦点、不进入截图。 |
| 教程库            | 搜索与状态筛选、新建/录制、重命名、移入回收站/恢复/彻底删除、加载内置示例（“配置 Python 开发环境”“批量重命名实验报告”）。                                                                                                                                                                                                            |
| 编辑器            | Tiptap 富文本（加粗、文字颜色、背景高亮、批注与批注列表）；Konva 图片标注（划线/线段/箭头/矩形/文字/马赛克与不透明遮挡块、锁定、拖动缩放）；每步最多 8 张图片，支持添加/删除/排序、前后帧切换、替换/主图管理；步骤上移/下移/拖拽排序、合并、拆分、删除与撤销；自动保存、版本冲突提示、历史版本回滚；敏感信息自查与确认门禁。         |
| AI 成稿与检查整理 | 见上文“迭代八”；保留 AI 初稿批量改写、单步重新生成、快照 revision 条件写回、归档旧版本、失败回退模板；AI 帮检查与整理建议只读/只给建议，逐条确认前不改教程。                                                                                                                                                                         |
| 导出与预检        | 导出前确定性预检（缺图、缺标题/正文、未确认、敏感信息未自查、无效打码、占位等原因）；PDF（A4 分页、保留文字颜色/高亮/批注/图片标注）、自包含 HTML（无脚本/外链，CSP 限制）、Markdown（降级需逐项确认）；白底深蓝黑主题；多图逐张烘焙；原子写入不覆盖旧文件；独立“导出记录”页。                                                       |
| 质量与安全        | 本地质量概览（只读聚合教程质量、待处理项、AI 使用统计、导出统计）；安全与隐私页及文档；密钥不落客户端用户数据目录；AI 运行记录仅保存元数据。                                                                                                                                                                                         |

## 快速开始

### 运行安装包

最终安装包位于 `release/WindowRecipe-1.0.0-x64-setup.exe`（约 122.9 MB，NSIS）。本机已覆盖安装到当前用户目录 `%LOCALAPPDATA%\Programs\WindowRecipe`，可从开始菜单或桌面“WindowRecipe”启动。

- 自动化测试与验收使用隔离的 `WR_USER_DATA_DIR`，不会改写默认 `%APPDATA%\windowrecipe` 教程数据。
- 首次以新版本启动默认数据目录时会自动执行 SQLite 迁移（当前 schema 版本 **7**：新增 `ai_settings` 无密钥偏好、`step_images`、深蓝黑导出/多图/AI 深度成稿；历史用户 Key 字段不再使用）。
- 录制全局快捷键可在侧栏「设置」修改；默认 `Ctrl+Alt+R` 开始/停止，`Ctrl+Alt+S` 停止，`Ctrl+Alt+P` 暂停/继续。

### 从源码运行

```powershell
cd D:\个人作品\windowrecipe
npm install
npm run build:uia        # 重新编译 C# UIA 助手（修改资源后需要）
npm run dev              # 开发模式
```

> 内置 AI 配置在构建时从被 `.gitignore` 忽略的 `.secrets/relay.json` 读取，或由 `WR_BUILTIN_AI_URL` / `WR_BUILTIN_AI_TOKEN` / `WR_BUILTIN_AI_MODEL` / `WR_BUILTIN_AI_VISION_MODEL` 环境变量覆盖（测试用）。不要把厂商 Key 写入仓库或客户端。

## 命令

| 命令                                                          | 作用                                                                  |
| ------------------------------------------------------------- | --------------------------------------------------------------------- |
| `npm run dev`                                                 | 开发模式（Electron + Vite）                                           |
| `npm run build`                                               | 主进程 / preload / 渲染层生产构建                                     |
| `npm run build:uia`                                           | 编译 `resources/UiaHelper.cs` 为 `resources/UiaHelper.exe`            |
| `npm run typecheck` / `npm run lint` / `npm run format:check` | 类型检查 / ESLint / Prettier 检查                                     |
| `npm test`                                                    | Vitest 单元测试（**12 个文件 / 134 项**）                             |
| `npm run verify`                                              | typecheck + lint + 单测 + 构建 + UIA 编译                             |
| `npm run test:e2e`                                            | 主流程 E2E（42 项）                                                   |
| `npm run test:e2e:ai`                                         | AI 初稿 / 重新生成 / 失败回退 E2E（25 项）                            |
| `npm run test:e2e:review`                                     | AI 帮检查 E2E（34 项）                                                |
| `npm run test:e2e:organize`                                   | AI 整理、质量概览、安全与隐私页 E2E（28 项）                          |
| `npm run test:e2e:deep`                                       | AI 深度成稿 + 多图 + 导出主题 E2E（31 项）                            |
| `npm run test:e2e:export`                                     | 导出与预检 E2E（45 项）                                               |
| `npm run test:e2e:recording`                                  | 录制增强 E2E（35 项）                                                 |
| `npm run test:rehearsal`                                      | 5 分钟现场彩排脚本（42 项）                                           |
| `npm run package`                                             | 生成 `release/WindowRecipe-1.0.0-x64-setup.exe`（安装包不提交到仓库） |

E2E 支持 `WR_E2E_EXE` 指向打包版/安装版可执行文件、`WR_E2E_OUT` 指定产物目录；AI 相关 E2E 通过 `WR_BUILTIN_AI_*` 指向本地 mock 服务。

## 迭代八验证结果（2026-12-21）

- `npm run verify` 通过：typecheck、ESLint、Prettier、**12 个测试文件 134 项单测**、生产构建、UIA 编译。
- 开发版 E2E 七套通过：主流程 42、导出 45、录制增强 35、AI 初稿 25、AI 帮检查 34、AI 整理/概览/安全 28、AI 深度成稿+多图 31。
- 安装包静默覆盖安装通过；**安装版复跑七套 E2E 全部通过**（42 / 45 / 35 / 25 / 34 / 28 / 31）。
- **安装包**：`release/WindowRecipe-1.0.0-x64-setup.exe`，128,853,187 字节，2026-12-21 16:29:27，SHA-256 `D88161DFB92ED8142868D6B36F8B4945B245B351CCD666693BE83C7A49B3FE2B`。
- **安装版 exe**：SHA-256 `34B2C8018763FFF468698C37250E08CAAF064B06371AC3AF602B2B65C3AA90A9`；`UiaHelper.exe` SHA-256 `AE9F9C27E92AD77BABCB68EC3DF48BB3EE7F84DC1CAEB2D5FCF23CC56A4759F9`（安装版与 `release/win-unpacked` 一致）。
- 内置配置检查：`app.asar` 主进程含中转地址与口令，渲染层 bundle 未发现 appToken；在线 `GET https://47.86.230.101.sslip.io/healthz` 正常，故意不带认证返回 401，带错误/正确口令在未配置厂商 Key 时返回 `relay_not_configured`（503）。
- 真实 DeepSeek 文本/视觉联调尚未执行（待用户提供 Key 后写入服务器 `/etc/windowrecipe-relay.env` 的 `DEEPSEEK_API_KEY` 并重启 `windowrecipe-relay`）。

证据与报告：[测试报告 §17](docs/test-report.md)、[迭代八记录](docs/iterations/iter-8-builtin-ai-relay-simplified-ui.md)、[迭代七记录](docs/iterations/iter-7-export-multi-image-ai-deep-draft.md)、[安全与隐私说明](docs/security-privacy.md)、`docs/evidence/iter-8/`。

## 内置 AI 中转部署

服务器：阿里云香港 ECS `i-j6cdn0xhulyasz3ih6pl`（`47.86.230.101`，Ubuntu 22.04）。域名：`47.86.230.101.sslip.io`（免费、免配置解析，使用 Let's Encrypt 证书）。部署文件见 [`deploy/relay/README.md`](deploy/relay/README.md)。

```text
客户端（appToken）──HTTPS──▶ Nginx ──▶ relay.py(127.0.0.1:8787) ──HTTPS──▶ DeepSeek API
                                                     ▲
                                      DEEPSEEK_API_KEY 仅存于 /etc/windowrecipe-relay.env
```

- 服务端 systemd 单元 `windowrecipe-relay.service`（DynamicUser、仅监听回环、文件系统加固）；Nginx 终止 TLS 并限制请求体 48 MB；Certbot 自动续期。
- 测试：`python -m unittest discover -s tests\relay -v`（12 项，进程内假上游，覆盖鉴权、白名单、图片、限流、并发、错误映射与不泄密）。
- 填入真实 `DEEPSEEK_API_KEY` 并重启 relay 后，`/healthz` 应显示 `"configured": true`；客户端无需重新打包即可使用真实模型。

## 数据与隐私（摘要）

- 教程、步骤、截图、标注、版本历史、AI 运行记录与导出记录默认仅存于本机 `%APPDATA%\windowrecipe`；没有账号体系、云同步、遥测或广告。
- 客户端不保存厂商 API Key，也不在用户数据目录保存任何模型 Key；`ai_settings` 仅保存开关、测试结果与偏好。
- 请求经内置中转发出；中转只转发白名单字段，固定模型 `deepseek-flash`，不记录对话内容、Key 或图片。
- 截图默认不上传；需同时开启“允许 AI 理解截图”并在每次弹窗内勾选授权，发送时本地烘焙标注与马赛克，不含操作前帧、原图、标注 JSON 或其他教程。
- 完整口径见 [docs/security-privacy.md](docs/security-privacy.md) 与应用内「安全与隐私」页。

## 目录结构

```text
windowrecipe/
├─ src/
│  ├─ main/                 Electron 主进程
│  │  ├─ db/                SQLite、迁移（v7）、仓储
│  │  ├─ services/          录制、步骤、教程、导出、预检、AI、设置、安全存储
│  │  │  └─ ai/             aiClient、aiSettingsService、aiDraftService、aiReview、aiOrganize、aiDeepDraft、aiPrompts
│  │  ├─ recording/         控制器、Windows 适配器、性能埋点
│  │  └─ index.ts           窗口、托盘、快捷键、IPC 接线
│  ├─ preload/              类型化 contextBridge API
│  ├─ shared/               类型、zod schema、状态机/步骤/预检/导出规则、内置 AI 配置
│  └─ renderer/src/         React 界面（教程库、录制准备、AI 助手、质量概览、导出记录、回收站、安全与隐私、设置、编辑器、AI Hub 与各弹窗）
├─ resources/               UiaHelper（C# 源码与 exe）、图标、示例数据
├─ deploy/relay/            中转服务 relay.py、systemd、Nginx 模板、安装脚本与 README
├─ tests/
│  ├─ unit/                 Vitest（134 项）
│  ├─ e2e/                  Playwright + Electron E2E（7 套）
│  ├─ rehearsal/            现场彩排脚本
│  ├─ perf/                 性能基准工具
│  └─ relay/                中转服务 unittest（12 项）
├─ docs/                    方案/迭代记录/测试报告/安全隐私/证据
├─ scripts/                 辅助脚本（图标、UIA 构建、截图等）
└─ electron.vite.config.ts  Vite 配置（从 .secrets/relay.json 注入内置 AI 配置）
```

## 仍待完成 / 已知边界

- **真实 DeepSeek 联调**：需用户提供 API Key，写入服务器 env 后验证真实文本与视觉请求及限流/错误处理；此前全部 AI 自动化使用本地 mock。
- **人工验收**：3 分钟演示视频与 5 分钟人工口述彩排由作者本人在真实设备上完成；全新干净 Windows 账户/虚拟机验收尚未完成（本机已完成安装版静默覆盖与隔离数据目录验证）。
- **功能边界**：不录制视频/音频、不自动回放；OCR 辅助打码、诊断包、自动备份恢复、受控 Agent 等 P1/P2 仍未实现；不采集悬停/鼠标移动与密码内容。
- **中转与运维**：`47.86.230.101.sslip.io` 为演示用免费域名（无品牌感），切换正式域名需重新签发证书并重新打包客户端；当前 SSH 22 对公网开放（仅密钥登录），可后续进一步限制来源 IP；服务器按量计费，香港实例 `¥0.167/小时`，300 元试用额度约可覆盖 1796 小时，超出需自付，请关注试用余额与到期时间。
- **安装包未签名**：Windows SmartScreen 可能提示未知发行者，需选择“仍要运行”。

## 课程与交付材料索引

- [测试报告](docs/test-report.md)（§17 为当前迭代）
- [迭代八记录](docs/iterations/iter-8-builtin-ai-relay-simplified-ui.md)（当前）
- [迭代七记录：白底深蓝黑导出 / 每步多图 / AI 深度成稿](docs/iterations/iter-7-export-multi-image-ai-deep-draft.md)
- [迭代六记录：AI 整理 / 质量概览 / 安全与隐私 / 视觉默认关闭](docs/iterations/iter-6-ai-organize-overview-security.md)
- [迭代四记录：录制增强 / 双帧 / 界面重构](docs/iterations/iter-4-recording-ui.md)
- [安全与隐私说明](docs/security-privacy.md)
- [中转服务部署说明](deploy/relay/README.md)
- 交付包中的《WindowRecipe 作品说明文档》《开发方案与实施计划》《方案一页纸》为课程文档，位于项目上级目录 `D:\个人作品`。

> 早期迭代细节（如迭代一至五的历史安装包哈希、旧 AI 配置界面与旧用户 Key 存储方式）已归档在对应迭代记录与 `docs/test-report.md` 历史章节中，不再适用于当前版本。
