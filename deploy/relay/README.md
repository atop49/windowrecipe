# WindowRecipe 内置 AI 中转服务

客户端不保存 DeepSeek API Key。应用只内置一个中转地址和随机访问口令；API Key 只存在于 ECS 的 `/etc/windowrecipe-relay.env`（chmod 600），由 systemd 注入进程环境，不会写入仓库、日志或界面。

> 部署状态（2026-12-21）：中转已上线并配置真实 DeepSeek Key；`/healthz` 返回 `configured: true`；无口令 401、携带正确口令的文本与图片请求均通过；安装版应用真实联调 25/25 断言通过（设置页握手、真实快速草稿、深度成稿纯文本、开启截图理解后的视觉成稿）。

```
WindowRecipe (Electron) ──HTTPS──▶ Nginx (Caddy 亦可) ──HTTP 127.0.0.1──▶ relay.py ──HTTPS──▶ api.deepseek.com
        (access token)                    47.86.230.101.sslip.io           Python 3 标准库      deepseek-flash
```

- 域名：`47.86.230.101.sslip.io`（sslip.io 免费泛解析，指向公网 IP，无需购买或配置 DNS）。
- 服务器：阿里云 ECS 中国香港 B，`2 vCPU / 2 GiB 经济型 e`，Ubuntu 22.04，实例 `i-j6cdn0xhulyasz3ih6pl`，公网 IP `47.86.230.101`。
- TLS：Let's Encrypt，由 certbot 配置到 Nginx；80 用于 ACME/跳转，443 提供代理。

## 服务端文件

| 文件                            | 作用                                                                                        |
| ------------------------------- | ------------------------------------------------------------------------------------------- |
| `relay.py`                      | 单文件 HTTP 服务：`GET /healthz`、`POST /v1/chat/completions`（也接受 `/chat/completions`） |
| `windowrecipe-relay.service`    | systemd 单元（DynamicUser、只读文件系统、环境变量注入）                                     |
| `nginx-windowrecipe-relay.conf` | Nginx HTTP 模板；certbot 负责补全 SSL 与 HTTP→HTTPS 跳转                                    |
| `install-server.sh`             | 一键安装脚本（idempotent，可重复运行）                                                      |

## 环境变量（`/etc/windowrecipe-relay.env`）

```dotenv
DEEPSEEK_API_KEY=sk-...                 # 仅服务端持有
RELAY_APP_TOKEN=<至少 24 字符的随机口令>   # 内置到客户端，用于阻断匿名滥用
UPSTREAM_MODEL=deepseek-flash
UPSTREAM_BASE_URL=https://api.deepseek.com/chat/completions
RELAY_HOST=127.0.0.1
RELAY_PORT=8787
MAX_BODY_MB=48
MAX_RPM=40
MAX_DAILY=600
MAX_CONCURRENCY=3
MAX_OUTPUT_TOKENS=4096
UPSTREAM_TIMEOUT_SECONDS=90
```

限制：单次请求最多 16 条消息、24 张图片（只接受 `data:image/(png|jpeg|gif|webp);base64,`，且只能放在 `user` 消息中）；单段文本最多 20 万字符；只转发 `model`（服务端强制）、`messages`、`temperature`、`max_tokens`（≤4096）、`response_format`（仅 `json_object`）、`top_p`（可选）、`stream=false`。

## 部署步骤

1. 在本地生成并保存环境变量文件（不要提交）：

   ```bash
   python3 - <<'PY'
   import secrets
   print("RELAY_APP_TOKEN=" + secrets.token_urlsafe(32))
   PY
   ```

2. 把本目录（或整个仓库）上传到服务器，并把环境变量文件放到 `/etc/windowrecipe-relay.env`（`chmod 600`）。
3. 以 root 执行：

   ```bash
   DOMAIN=47.86.230.101.sslip.io bash deploy/relay/install-server.sh
   ```

4. 验证：

   ```bash
   curl -fsS http://127.0.0.1:8787/healthz | python3 -m json.tool
   curl -fsS https://47.86.230.101.sslip.io/healthz | python3 -m json.tool
   sudo systemctl status windowrecipe-relay --no-pager
   sudo journalctl -u windowrecipe-relay -n 20 --no-pager
   ```

   期望 `healthz` 返回 `{"ok": true, "service": "windowrecipe-relay", "version": "1.0.0", "model": "deepseek-flash", "configured": true, ...}`；尚未写入 `DEEPSEEK_API_KEY` 时 `configured` 为 `false`，聊天接口返回 503 `relay_not_configured`。

## API 行为

### `GET /healthz`

返回服务名、版本、模型名、是否已配置密钥、运行秒数；不返回任何密钥。

### `POST /v1/chat/completions`

请求头：`Authorization: Bearer <RELAY_APP_TOKEN>`，`Content-Type: application/json`。

请求体沿用 OpenAI Chat Completions 的最小子集；文本消息 `content` 为字符串，带截图时 `content` 为 `[{type:"text",text:...},{type:"image_url",image_url:{url:"data:image/png;base64,..."}}]`。响应原样透传 DeepSeek 的 JSON。

错误统一为 `{"error":{"message":..., "type":"relay_error", "code":...}}`：

| HTTP | code                                                                    | 含义                          |
| ---- | ----------------------------------------------------------------------- | ----------------------------- |
| 400  | `invalid_request` / `relay_upstream_bad_request`                        | 请求格式不合法 / 上游拒绝请求 |
| 401  | `invalid_app_token`                                                     | 访问口令缺失或不匹配          |
| 413  | `payload_too_large`                                                     | 请求体超过 48 MiB             |
| 429  | `relay_rate_limited` / `relay_busy` / `relay_upstream_rate_limited`     | 本地限额/并发繁忙/上游限流    |
| 502  | `relay_upstream_auth` / `relay_upstream_error` / `relay_internal_error` | 服务端配置或上游错误          |
| 503  | `relay_not_configured`                                                  | 尚未配置 DeepSeek Key         |
| 504  | `relay_upstream_timeout`                                                | 上游超时                      |

上游返回 401/403 时不透传上游错误正文（避免把服务端配置问题暴露给客户端，也避免密钥猜测）；只记录状态码。

## 本地验证

`tests/relay/test_relay.py` 用本地假上游覆盖：口令校验、请求字段白名单、图片只在 `user` 消息、JSON 响应透传、上游错误映射、请求体上限、每分钟限流与 `healthz`。运行方式：

```bash
python3 -m unittest discover -s tests/relay -v
```

## 运维注意

- 访问口令内置在桌面客户端中，只能阻止匿名滥用，不能防止有能力的用户提取；因此服务端仍须保留限额、模型固定与图片大小限制。
- 日志只包含状态、耗时、字节数、图片数；不记录请求内容、响应内容、Key 或口令。
- 上线真实 Key 后，先做一次**纯文本最小请求**，再做一次**带 `data:image/png;base64` 截图的最小请求**，确认模型在真实账号下接受这两种格式。2026-12-21 实测（`deepseek-flash`）：纯文本（含 `response_format: json_object`）与带图请求均可返回；**带图片的请求不兼容 `response_format: json_object`**（上游 400），因此客户端把“截图观察”改为普通文本请求（`json:false`、`maxTokens:1200`、`temperature:0.1`、`timeoutMs:35000`），随后再用 JSON 模式综合成稿。握手/视觉连接测试需给足 `maxTokens`（客户端已设为 1024），过低会被推理内容截断。
- 证书续期由 `certbot.timer` 自动完成；修改 Nginx 配置后执行 `nginx -t && systemctl reload nginx`。
- ECS 安全组只保留 22（SSH，仅密钥）、80（ACME/跳转）、443（HTTPS）和 ICMP；`sshd` 已设置为仅允许密钥登录 root。SSH 来源暂为 `0.0.0.0/0`（当前网络出口 IP 会变化），请留意。
