# 迭代八：内置 AI 服务、中转部署与 AI 界面整合

> 日期：2026-12-21。状态：代码、自动化验证、打包与安装验收完成；**真实 DeepSeek API Key 尚未配置**，待用户提供后只做服务端配置与联调（无需重新打包客户端）。对应测试报告 §17。

## 1. 背景与用户要求

迭代七交付后，用户提出：

1. 客户端不要把 API Key 暴露给使用者，不要让用户自行填写接口地址、模型与 Key；方便验收和展示，把模型的 API Key **内置到应用里**，AI 助手只保留启用和必要设置；
2. 编辑器 AI 入口太多、界面太乱：把「深度成稿」和「生成 AI 初稿」合并成一个功能，「检查」和「整理」合并成一个功能，并优化编辑器界面；
3. 先出方案并确认是否需要服务器；确认后采购/申请服务器完成部署。

安全边界：如果直接把模型厂商 Key 硬编码在客户端，解包即可获取并滥用。经讨论用户确认采用 **方案 B：客户端只内置 WindowRecipe 自建中转头（URL + 应用口令），真正厂商 Key 只保存在中转服务器**。用户在后台申请阿里云 ECS 免费试用（个人认证，300 元抵扣额度），由助手继续完成服务器配置、部署与客户端改造。

## 2. 方案总览

```text
WindowRecipe 客户端（只含中转 URL + appToken，不含厂商 Key）
        │ HTTPS POST /v1/chat/completions（Bearer appToken）
        ▼
Nginx（47.86.230.101.sslip.io，Let's Encrypt 证书）
        ▼ 127.0.0.1:8787
relay.py：鉴权、白名单、限流、并发、脱敏日志
        │ HTTPS（Bearer DEEPSEEK_API_KEY，仅服务器 env）
        ▼
DeepSeek Chat Completions（固定模型 deepseek-flash，文本/可选视觉）
```

- **不信任客户端参数**：中转固定上游模型与地址，只转发 `model/messages/max_tokens/temperature/top_p/response_format/stream=false` 等白名单字段；请求体 ≤48 MiB；并发 3；40 次/分钟、600 次/日；图片仅允许 `user` 消息中的 base64 data URL（PNG/JPEG/GIF/WebP），最多 24 张；拒绝 `stream=true` 与其他 content block。
- **日志脱敏**：只记录状态码、耗时、图片数、字节数；不记录 appToken、厂商 Key、对话文本、图片或提示词。
- **失败降级**：上游未配置 Key 返回 503 `relay_not_configured`；鉴权失败 401；上游 401/403 映射为 502 `relay_upstream_auth`（不回显上游正文）；429/5xx/超时分别映射并规范化；客户端保留本地模板/既有内容，可继续人工编辑与导出。

## 3. 服务端部署（2026-12-21）

- **实例**：阿里云香港 B，`i-j6cdn0xhulyasz3ih6pl`，规格 `ecs.e-c1m1.large`（2 vCPU / 2 GiB，40 GiB ESSD Entry），Ubuntu 22.04.5，公网 `47.86.230.101`，系统盘/流量按试用额度抵扣（约 ¥0.167/小时，每小时抵扣上限 ¥0.833）。
- **网络与登录**：安全组 `sg-j6cdn0xhulyasz3kdf12` 入方向放行 HTTP 80、HTTPS 443、SSH 22、ICMP，删除默认 RDP 3389；SSH 使用 ED25519 密钥对 `windowrecipe-ecs`（仅公钥导入阿里云，私钥只在本机 `_work/ecs-ssh/`，不入库）；sshd 设置 `PermitRootLogin prohibit-password`、`PasswordAuthentication no`、`KbdInteractiveAuthentication no`、`PubkeyAuthentication yes`。SSH 22 暂对 `0.0.0.0/0` 开放（本机出口 IP 不固定且需避免锁死），后续可收紧来源。
- **域名与证书**：使用免费泛解析域名 `47.86.230.101.sslip.io`（免注册、免 DNS 配置），Certbot 通过 Nginx 插件签发 Let's Encrypt 证书并自动续期、强制 HTTPS 跳转。
- **中转服务安装**：`/opt/windowrecipe-relay/relay.py`，systemd `windowrecipe-relay.service`（DynamicUser、`NoNewPrivileges`、`ProtectSystem=strict`、`ProtectHome`、`PrivateTmp`、`PrivateDevices`、`RestrictAddressFamilies` 等）；仅监听 `127.0.0.1:8787`；Nginx `client_max_body_size 48m`、`proxy_request_buffering off`、`proxy_buffering off` 等，关闭 access log 避免 URL/指纹外泄。
- **环境变量**（`/etc/windowrecipe-relay.env`，权限 600）：`RELAY_APP_TOKEN`（43 字符随机，仅本地 `.secrets/relay.json` 与服务器 env）、`DEEPSEEK_API_KEY`（**当前为空**）、`UPSTREAM_MODEL=deepseek-flash`、`UPSTREAM_BASE_URL=https://api.deepseek.com/chat/completions`、`RELAY_HOST=127.0.0.1`、`RELAY_PORT=8787`、`MAX_BODY_MB=48`、`MAX_RPM=40`、`MAX_DAILY=600`、`MAX_CONCURRENCY=3`、`MAX_OUTPUT_TOKENS=4096`、`UPSTREAM_TIMEOUT_SECONDS=90`。
- **当前线上状态**：`GET /healthz` → `{"ok":true,"service":"windowrecipe-relay","version":"1.0.0","model":"deepseek-flash","configured":false,...}`；携带 appToken 请求 `/v1/chat/completions` → 503 `relay_not_configured`；无认证 → 401。密钥待用户提供后通过 SSH 写入 env 并重启服务。
- 部署资产：`deploy/relay/relay.py`、`windowrecipe-relay.service`、`nginx-windowrecipe-relay.conf`、`install-server.sh`、`README.md` 与 `tests/relay/test_relay.py`（12 项标准库 unittest，假上游，全部通过）。

## 4. 客户端改造

### 4.1 内置 AI 配置与设置层

- 新增 `src/shared/builtinAi.ts`：`getBuiltinAiConfig()`、`isBuiltinAiReady()`。环境变量 `WR_BUILTIN_AI_URL/TOKEN/MODEL/VISION_MODEL` 优先（E2E/mock 使用），否则使用构建期常量 `__WR_BUILTIN_AI__`，默认模型 `deepseek-flash`。
- `electron.vite.config.ts`：构建时读取 `.secrets/relay.json`（不存在时为空配置），对 baseUrl 自动补 `/v1`，仅注入主/渲染共享常量；`.secrets/` 不入库。构建后检索确认：appToken 只在主进程包，`out/renderer/assets/*.js` 无泄露。
- `src/main/services/ai/aiSettingsService.ts` 重写：不再使用 `safeStorage` 或用户 Key，只在 `settings.extra.ai` 保存 `{enabled, autoDraft, sendWindowTitle, visionEnabled, lastTest, visionLastTest}`；`getView()` 派生兼容字段 `ready/serviceName/reason/hasKey/keyAvailable/visionKeyAvailable`；`getRuntimeConfig/requireConfig/getVisionRuntimeConfig/visionUnavailableReason/testConnection/testVisionConnection` 保持原调用接口。`src/shared/types.ts` 中 `AiSettingsView` 增 `ready/serviceName/reason`，`AiSettingsPatch` 收窄为四个布尔开关；`src/main/ipc.ts` zod schema 同步。
- `aiClient.ts` 错误文案更新为内置服务语境（401/403 → “AI 服务鉴权失败，请安装最新版应用或稍后重试。”；503 特判；不清除重试/JSON 修复/超时策略）。

### 4.2 AI 功能归并与编辑器简化

- 新增 `src/renderer/src/components/AiHubDialog.tsx`：
  - 「AI 成稿」选择 **深度成稿**（`AiDeepDraftDialog`：整篇/当前步骤，可选截图理解需逐次同意；逐条确认应用并归档旧版本）或 **快速草稿**（原“生成 AI 初稿”，后台批量改写仍是草稿的纯文本步骤，不发送截图；先 `withCleanDraft()` 保存当前修改）。
  - 「AI 检查整理」选择 **检查问题**（`AiReviewDialog`：只读审校，可选视觉逐次同意）或 **整理步骤**（`AiOrganizeDialog`：合并/拆分/补全建议，逐条确认后应用）。
- 顶部动作区压缩为：`AI 成稿`、`AI 检查整理`、`历史版本`、`预检并导出`、`确认本步`；保留自动保存、步骤轨（排序/合并/拆分/删除）、文字格式、图片标注、敏感自查与确认门禁。
- 编辑器右栏删除大段重复说明与冗余“AI 初稿”提示卡，保留“本步检查”（状态、敏感自查、确认按钮说明）与“教程信息”（标题/简介来源、步骤统计、简介编辑、保存）；界面更紧凑，主编辑区更宽。
- 三个子弹窗就绪判断统一为 `aiSettings.ready`，文案去除“配置 Base URL/API Key/独立视觉模型”，改称“允许 AI 理解截图”；测试标识保留并新增 AI Hub 二选一入口（E2E 已迁移）。
- `SettingsPage.tsx`：AI 分支重写为“内置 AI 服务”卡片——状态徽章（内置 AI 服务已就绪/已关闭/不可用）、当前模型、不可用原因、四个开关（启用 AI 助手、录制结束后自动生成 AI 初稿、允许 AI 理解截图、向 AI 发送窗口标题）、测试内置服务按钮与最近结果、AI 运行记录；右侧隐私/降级说明同步；删除所有用户 Key/Base URL/模型输入与保存/清除逻辑。
- `SecurityPage.tsx` 与 `docs/security-privacy.md`（security-v2）：更新数据流、存储表、AI 场景表、内置中转与服务器端 Key 说明、视觉授权与边界；README 与测试报告更新为当前版本。

## 5. 验证结果

- `npm run verify`：typecheck、ESLint、Prettier、**12 个测试文件 134 项单测**、生产构建、UIA 编译通过。新增 `tests/unit/aiSettingsService.test.ts` 6 项。
- 开发版七套 E2E：主流程 **42**、导出 **45**、录制增强 **35**、AI 初稿 **25**、AI 帮检查 **34**、AI 整理/概览/安全 **28**、AI 深度成稿/多图 **31**，全部通过。
- 安装包：`release/WindowRecipe-1.0.0-x64-setup.exe`，128,853,187 字节，2026-12-21 16:29:27，SHA-256 `D88161DFB92ED8142868D6B36F8B4945B245B351CCD666693BE83C7A49B3FE2B`（安全与隐私页定稿后的最终重建）。
- 静默 `/S` 覆盖安装到 `%LOCALAPPDATA%\Programs\WindowRecipe`；安装版 exe SHA-256 `34B2C8018763FFF468698C37250E08CAAF064B06371AC3AF602B2B65C3AA90A9`，与 `win-unpacked` 一致；`UiaHelper.exe` SHA-256 `AE9F9C27E92AD77BABCB68EC3DF48BB3EE7F84DC1CAEB2D5FCF23CC56A4759F9`。安装版七套 E2E 全部通过（42 / 45 / 35 / 25 / 34 / 28 / 31）。
- E2E 迁移说明：AI 相关测试不再通过 `ai.updateSettings` 写 baseUrl/apiKey，改用 `WR_BUILTIN_AI_URL/TOKEN/MODEL/VISION_MODEL` 指向本地 mock（mock base 带 `/v1`）；UI 入口先点击“AI 成稿”/“AI 检查整理” Hub 按钮再选择子功能；设置页断言改为内置服务/允许截图理解开关。`run-e2e.mjs` 的确认按钮容器由 `.ed2-side` 改为 `.ed2-head`。
- 修复记录：`tests/unit/aiSettingsService.test.ts` 中 `vi.fn` 参数推断导致的 TS 错误与 lint 未用参数；`AiHubDialog` 增加按阶段 `data-testid`/ARIA；E2E mock 服务端对测试握手/视觉探测分支调整；安全页 `整理建议` 关键字保持。

## 6. 待完成与风险

1. **真实 DeepSeek Key 未配置**：用户还未提供。需要用户将 Key 提供后写入服务器 `/etc/windowrecipe-relay.env` 的 `DEEPSEEK_API_KEY` 并 `systemctl restart windowrecipe-relay`，再验证真实文本与视觉请求；这之前所有 AI 自动化结果仅代表 mock 流程，不代表真实模型输出质量。
2. **人工验收**：作者本人 3 分钟演示视频、5 分钟口述彩排、最终作品说明文档与 AI 使用说明定稿仍未完成；全新 Windows 测试账户/VM 验收仍未完成。
3. **中转安全模型**：客户端内置 appToken 可被提取并在限流/并发/固定模型白名单内调用中转，适合个人课程演示而非多租户商用；若公开分发应改为账号登录/每用户令牌/配额。`47.86.230.101.sslip.io` 为演示用免费域名，正式域名需重签证书并重新打包。
4. **费用**：香港实例约 ¥0.167/小时，300 元额度约覆盖 1796 小时（约 75 天），超出按量自付；请关注试用中心并及时释放/续费。安全组暂保留 22 对公网 + 仅密钥登录。
5. **无 OCR**：敏感内容仍需人工检查/打码；AI 不保证识别所有敏感信息。
6. 安装包未签名，SmartScreen 可能提示；`release/`、`_work/`、`.secrets/`、`__pycache__` 不入库。
7. 后续可用性优化：AI 深度成稿的逐条应用目前是一次点击一条，尚未提供“预览后全选应用”；可结合课堂演示反馈迭代。

## 7. 证据与文档

- 测试报告：`docs/test-report.md` §17。
- 证据目录：`docs/evidence/iter-8/`（`e2e/` 开发版与安装版日志、`e2e/final-verify.log`；`ui/` 内置 AI 设置/ Hub / 深度成稿/编辑器截图；`package/package-summary.txt`；`deployment/` 健康检查、401 与未配置 503 输出）。
- 安全：`docs/security-privacy.md`（security-v2）、应用内“安全与隐私”页。
- 中转：`deploy/relay/README.md`、`tests/relay/test_relay.py`。
