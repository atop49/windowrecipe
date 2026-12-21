#!/usr/bin/env python3
"""WindowRecipe AI 中转服务（Python 标准库实现）。

客户端只持有随机访问口令；DeepSeek API Key 只存在于服务端环境变量中。
服务只提供两个入口：
  GET  /healthz                 健康检查（不泄露密钥）
  POST /v1/chat/completions     OpenAI 兼容的 Chat Completions 代理

安全边界：
- 只允许固定上游模型（默认 deepseek-flash），客户端不能选择模型；
- 只转发白名单字段；图片只接受 data:image/(png|jpeg|gif|webp);base64；
- 请求体上限 48 MiB、并发上限、每分钟/每日限额；
- 只把元数据（状态、耗时、字节数、图片数、token 用量）写入日志，
  不记录对话内容、图片、API Key 或访问口令。
"""

from __future__ import annotations

import hmac
import json
import logging
import os
import signal
import socket
import ssl
import sys
import threading
import time
import urllib.error
import urllib.request
from collections import deque
from datetime import datetime, timezone
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from typing import Any

VERSION = "1.0.0"
MAX_MESSAGES = 16
MAX_IMAGES = 24
MAX_TEXT_CHARS = 200_000
MAX_UPSTREAM_RESPONSE = 8 * 1024 * 1024
IMAGE_PREFIXES = (
    "data:image/png;base64,",
    "data:image/jpeg;base64,",
    "data:image/jpg;base64,",
    "data:image/gif;base64,",
    "data:image/webp;base64,",
)
ALLOWED_PATHS = ("/v1/chat/completions", "/chat/completions")

log = logging.getLogger("windowrecipe-relay")


def env_int(name: str, default: int) -> int:
    raw = os.environ.get(name, "").strip()
    if not raw:
        return default
    try:
        return int(raw)
    except ValueError:
        raise SystemExit(f"{name} 必须是整数")


def env_float(name: str, default: float) -> float:
    raw = os.environ.get(name, "").strip()
    if not raw:
        return default
    try:
        return float(raw)
    except ValueError:
        raise SystemExit(f"{name} 必须是数字")


class Settings:
    def __init__(self) -> None:
        self.host = os.environ.get("RELAY_HOST", "127.0.0.1")
        self.port = env_int("RELAY_PORT", 8787)
        self.model = os.environ.get("UPSTREAM_MODEL", "deepseek-flash").strip() or "deepseek-flash"
        self.upstream_url = os.environ.get(
            "UPSTREAM_BASE_URL", "https://api.deepseek.com/chat/completions"
        ).strip()
        self.api_key = os.environ.get("DEEPSEEK_API_KEY", "").strip()
        self.app_token = os.environ.get("RELAY_APP_TOKEN", "").strip()
        self.max_body_bytes = env_int("MAX_BODY_MB", 48) * 1024 * 1024
        self.max_rpm = env_int("MAX_RPM", 40)
        self.max_daily = env_int("MAX_DAILY", 600)
        self.max_concurrency = env_int("MAX_CONCURRENCY", 3)
        self.max_output_tokens = env_int("MAX_OUTPUT_TOKENS", 4096)
        self.upstream_timeout = env_float("UPSTREAM_TIMEOUT_SECONDS", 90.0)
        if self.max_body_bytes < 1024 or self.max_body_bytes > 48 * 1024 * 1024:
            raise SystemExit("MAX_BODY_MB 必须在 1..48 之间")
        if self.max_rpm < 1 or self.max_daily < 1 or self.max_concurrency < 1:
            raise SystemExit("限流/并发参数必须为正数")
        if not self.upstream_url.startswith("https://") and not self.upstream_url.startswith("http://"):
            raise SystemExit("UPSTREAM_BASE_URL 必须是 http(s) 地址")


class RateLimiter:
    def __init__(self, max_rpm: int, max_daily: int) -> None:
        self.max_rpm = max_rpm
        self.max_daily = max_daily
        self._lock = threading.Lock()
        self._recent: deque[float] = deque()
        self._day = ""
        self._daily = 0

    def allow(self) -> tuple[bool, str]:
        now = time.monotonic()
        today = datetime.now(timezone.utc).date().isoformat()
        with self._lock:
            while self._recent and now - self._recent[0] > 60.0:
                self._recent.popleft()
            if len(self._recent) >= self.max_rpm:
                return False, "minute"
            if self._day != today:
                self._day = today
                self._daily = 0
            if self._daily >= self.max_daily:
                return False, "daily"
            self._recent.append(now)
            self._daily += 1
            return True, ""


class BodyTooLarge(Exception):
    pass


class BadRequest(Exception):
    pass


def _safe_int(value: Any, name: str, minimum: int, maximum: int) -> int:
    if isinstance(value, bool) or not isinstance(value, int) or value < minimum:
        raise BadRequest(f"{name} 参数不合法")
    return min(value, maximum)


def build_upstream_payload(data: Any, settings: Settings) -> tuple[dict[str, Any], int]:
    """校验客户端请求并生成发往 DeepSeek 的最小请求体。返回 (payload, 图片数)。"""
    if not isinstance(data, dict):
        raise BadRequest("请求体必须是 JSON 对象")
    if data.get("stream") not in (None, False):
        raise BadRequest("未开放流式输出")
    messages = data.get("messages")
    if not isinstance(messages, list) or not (1 <= len(messages) <= MAX_MESSAGES):
        raise BadRequest(f"messages 必须是 1..{MAX_MESSAGES} 条消息")

    cleaned: list[dict[str, Any]] = []
    image_count = 0
    for message in messages:
        if not isinstance(message, dict):
            raise BadRequest("消息格式不合法")
        role = message.get("role")
        if role not in ("system", "user", "assistant"):
            raise BadRequest("消息 role 只允许 system / user / assistant")
        content = message.get("content")
        if isinstance(content, str):
            if len(content) > MAX_TEXT_CHARS:
                raise BadRequest("单条文本过长")
            cleaned.append({"role": role, "content": content})
            continue
        if not isinstance(content, list) or not content:
            raise BadRequest("消息 content 必须是字符串或非空内容块数组")
        parts: list[dict[str, Any]] = []
        for part in content:
            if not isinstance(part, dict):
                raise BadRequest("内容块格式不合法")
            kind = part.get("type")
            if kind == "text":
                text = part.get("text")
                if not isinstance(text, str) or len(text) > MAX_TEXT_CHARS:
                    raise BadRequest("text 内容块不合法")
                parts.append({"type": "text", "text": text})
            elif kind == "image_url":
                if role != "user":
                    raise BadRequest("图片只能放在 user 消息中")
                image_url = part.get("image_url")
                if not isinstance(image_url, dict):
                    raise BadRequest("image_url 内容块不合法")
                url = image_url.get("url")
                if not isinstance(url, str) or not url.startswith(IMAGE_PREFIXES):
                    raise BadRequest("图片只接受 PNG/JPEG/GIF/WebP 的 base64 data URL")
                image_count += 1
                if image_count > MAX_IMAGES:
                    raise BadRequest(f"单次最多 {MAX_IMAGES} 张图片")
                normalized: dict[str, Any] = {"url": url}
                detail = image_url.get("detail")
                if detail in ("auto", "low", "high"):
                    normalized["detail"] = detail
                parts.append({"type": "image_url", "image_url": normalized})
            else:
                raise BadRequest("不支持的内容块类型")
        if not parts:
            raise BadRequest("消息 content 不能为空")
        cleaned.append({"role": role, "content": parts})

    temperature = data.get("temperature", 0.2)
    if isinstance(temperature, bool) or not isinstance(temperature, (int, float)):
        raise BadRequest("temperature 参数不合法")
    temperature = max(0.0, min(1.5, float(temperature)))

    max_tokens_raw = data.get("max_tokens")
    if max_tokens_raw is None:
        max_tokens = settings.max_output_tokens
    else:
        max_tokens = _safe_int(max_tokens_raw, "max_tokens", 1, settings.max_output_tokens)

    upstream: dict[str, Any] = {
        "model": settings.model,
        "messages": cleaned,
        "temperature": temperature,
        "max_tokens": max_tokens,
        "stream": False,
    }
    response_format = data.get("response_format")
    if response_format is not None:
        if response_format != {"type": "json_object"}:
            raise BadRequest("只支持 response_format={\"type\":\"json_object\"}")
        upstream["response_format"] = {"type": "json_object"}
    top_p = data.get("top_p")
    if top_p is not None:
        if isinstance(top_p, bool) or not isinstance(top_p, (int, float)) or not (0 <= top_p <= 1):
            raise BadRequest("top_p 参数不合法")
        upstream["top_p"] = float(top_p)
    return upstream, image_count


def call_upstream(payload: dict[str, Any], settings: Settings) -> tuple[int, bytes, dict[str, str]]:
    body = json.dumps(payload, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
    request = urllib.request.Request(
        settings.upstream_url,
        data=body,
        method="POST",
        headers={
            "Authorization": f"Bearer {settings.api_key}",
            "Content-Type": "application/json",
            "Accept": "application/json",
            "User-Agent": f"WindowRecipe-Relay/{VERSION}",
        },
    )
    context = ssl.create_default_context()
    try:
        with urllib.request.urlopen(request, timeout=settings.upstream_timeout, context=context) as resp:
            raw = resp.read(MAX_UPSTREAM_RESPONSE + 1)
            if len(raw) > MAX_UPSTREAM_RESPONSE:
                return 502, b"", {}
            headers = {k.lower(): v for k, v in resp.headers.items()}
            return resp.status, raw, headers
    except urllib.error.HTTPError as exc:
        try:
            raw = exc.read(512 * 1024)
        except Exception:
            raw = b""
        headers = {k.lower(): v for k, v in (exc.headers or {}).items()}
        return exc.code, raw, headers
    except urllib.error.URLError as exc:
        if isinstance(exc.reason, (TimeoutError, socket.timeout)):
            return 504, b"", {}
        return 502, b"", {}
    except (TimeoutError, socket.timeout):
        return 504, b"", {}
    except Exception:
        return 502, b"", {}


def upstream_error_detail(raw: bytes) -> str:
    try:
        obj = json.loads(raw.decode("utf-8", "replace"))
        err = obj.get("error") if isinstance(obj, dict) else None
        message = err.get("message") if isinstance(err, dict) else None
        if isinstance(message, str):
            return message.strip()[:300]
    except Exception:
        pass
    return ""


class RelayServer(ThreadingHTTPServer):
    allow_reuse_address = True
    daemon_threads = True

    def __init__(self, addr: tuple[str, int], settings: Settings) -> None:
        super().__init__(addr, RelayHandler)
        self.settings = settings
        self.limiter = RateLimiter(settings.max_rpm, settings.max_daily)
        self.gate = threading.BoundedSemaphore(settings.max_concurrency)
        self.started_at = time.time()


class RelayHandler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"
    timeout = 30

    @property
    def cfg(self) -> Settings:
        return self.server.settings  # type: ignore[attr-defined]

    def version_string(self) -> str:
        return f"WindowRecipe-Relay/{VERSION}"

    def log_message(self, fmt: str, *args: Any) -> None:  # noqa: A003
        return

    def _send_bytes(
        self,
        status: int,
        body: bytes,
        content_type: str = "application/json; charset=utf-8",
        extra_headers: dict[str, str] | None = None,
        close: bool = False,
    ) -> None:
        try:
            self.send_response(status)
            self.send_header("Content-Type", content_type)
            self.send_header("Content-Length", str(len(body)))
            self.send_header("Cache-Control", "no-store")
            self.send_header("X-Content-Type-Options", "nosniff")
            if close:
                self.send_header("Connection", "close")
                self.close_connection = True
            for key, value in (extra_headers or {}).items():
                self.send_header(key, value)
            self.end_headers()
            self.wfile.write(body)
        except (BrokenPipeError, ConnectionResetError):
            pass

    def _json(self, status: int, obj: Any, extra_headers: dict[str, str] | None = None, close: bool = False) -> None:
        body = json.dumps(obj, ensure_ascii=False).encode("utf-8")
        self._send_bytes(status, body, extra_headers=extra_headers, close=close)

    def _error(self, status: int, message: str, code: str, extra_headers: dict[str, str] | None = None, close: bool = False) -> None:
        self._json(
            status,
            {"error": {"message": message, "type": "relay_error", "code": code}},
            extra_headers=extra_headers,
            close=close,
        )

    def do_GET(self) -> None:  # noqa: N802
        path = self.path.split("?", 1)[0]
        if path != "/healthz":
            self._error(404, "未找到接口。", "not_found")
            return
        self._json(
            200,
            {
                "ok": True,
                "service": "windowrecipe-relay",
                "version": VERSION,
                "model": self.cfg.model,
                "configured": bool(self.cfg.api_key),
                "uptimeSeconds": int(time.time() - self.server.started_at),  # type: ignore[attr-defined]
            },
        )

    def _read_body(self) -> bytes:
        transfer_encoding = (self.headers.get("Transfer-Encoding") or "").lower()
        if "chunked" in transfer_encoding:
            chunks: list[bytes] = []
            total = 0
            while True:
                line = self.rfile.readline(128)
                if not line:
                    raise BadRequest("请求体不完整")
                try:
                    size = int(line.split(b";", 1)[0].strip(), 16)
                except ValueError as exc:
                    raise BadRequest("chunked 编码不合法") from exc
                if size == 0:
                    while True:
                        trailer = self.rfile.readline(1024)
                        if trailer in (b"\r\n", b"\n", b""):
                            break
                    break
                total += size
                if total > self.cfg.max_body_bytes:
                    raise BodyTooLarge()
                data = self.rfile.read(size)
                if len(data) != size:
                    raise BadRequest("请求体不完整")
                chunks.append(data)
                self.rfile.read(2)
            return b"".join(chunks)
        content_length = self.headers.get("Content-Length")
        if content_length is None:
            raise BadRequest("缺少 Content-Length")
        try:
            length = int(content_length)
        except ValueError as exc:
            raise BadRequest("Content-Length 不合法") from exc
        if length < 0:
            raise BadRequest("Content-Length 不合法")
        if length > self.cfg.max_body_bytes:
            raise BodyTooLarge()
        data = self.rfile.read(length)
        if len(data) != length:
            raise BadRequest("请求体不完整")
        return data

    def do_POST(self) -> None:  # noqa: N802
        started = time.monotonic()
        path = self.path.split("?", 1)[0]
        if path not in ALLOWED_PATHS:
            self._error(404, "未找到接口。", "not_found")
            return
        auth = self.headers.get("Authorization") or ""
        token = auth[7:].strip() if auth.lower().startswith("bearer ") else ""
        if not self.cfg.app_token or not hmac.compare_digest(token, self.cfg.app_token):
            self._error(401, "访问口令无效。", "invalid_app_token", close=True)
            return
        if not self.cfg.api_key:
            self._error(503, "内置 AI 服务的上游密钥尚未配置。", "relay_not_configured", close=True)
            return
        try:
            raw = self._read_body()
            data = json.loads(raw.decode("utf-8"))
            upstream_payload, image_count = build_upstream_payload(data, self.cfg)
        except BodyTooLarge:
            self._error(413, "请求体过大（上限 48 MiB）。", "payload_too_large", close=True)
            return
        except (BadRequest, json.JSONDecodeError, UnicodeDecodeError) as exc:
            self._error(400, str(exc) if isinstance(exc, BadRequest) else "请求体不是合法 JSON。", "invalid_request", close=True)
            return

        allowed, reason = self.server.limiter.allow()  # type: ignore[attr-defined]
        if not allowed:
            message = "已达到每分钟请求上限，请稍后重试。" if reason == "minute" else "已达到今日请求上限。"
            self._error(429, message, "relay_rate_limited", extra_headers={"Retry-After": "5" if reason == "minute" else "3600"})
            log.warning("chat rate_limited reason=%s", reason)
            return
        gate = self.server.gate  # type: ignore[attr-defined]
        if not gate.acquire(blocking=False):
            self._error(429, "AI 服务繁忙，请稍后重试。", "relay_busy", extra_headers={"Retry-After": "2"})
            log.warning("chat busy")
            return
        upstream_started = time.monotonic()
        try:
            upstream_status, upstream_raw, upstream_headers = call_upstream(upstream_payload, self.cfg)
        except Exception as exc:  # 只记录异常类型，不记录请求内容或密钥
            log.error("chat internal_error type=%s", type(exc).__name__)
            self._error(502, "AI 服务暂时不可用，请稍后重试。", "relay_internal_error")
            return
        finally:
            gate.release()
        upstream_ms = int((time.monotonic() - upstream_started) * 1000)
        total_ms = int((time.monotonic() - started) * 1000)

        if upstream_status == 200:
            self._send_bytes(
                200,
                upstream_raw,
                content_type=upstream_headers.get("content-type", "application/json; charset=utf-8"),
            )
            log.info(
                "chat ok duration_ms=%d upstream_ms=%d images=%d response_bytes=%d",
                total_ms,
                upstream_ms,
                image_count,
                len(upstream_raw),
            )
            return
        if upstream_status == 429:
            try:
                retry_after = max(1, min(60, int(upstream_headers.get("retry-after", "3"))))
            except (TypeError, ValueError):
                retry_after = 3
            self._error(
                429,
                "AI 上游繁忙，请稍后重试。",
                "relay_upstream_rate_limited",
                extra_headers={"Retry-After": str(retry_after)},
            )
            log.warning("chat upstream_rate_limited upstream_ms=%d", upstream_ms)
            return
        if upstream_status in (401, 403):
            # 上游鉴权失败属于运维配置问题，对客户端只返回通用错误。
            self._error(502, "AI 服务暂时不可用（服务端配置错误）。", "relay_upstream_auth")
            log.error("chat upstream_auth_failed status=%s upstream_ms=%d", upstream_status, upstream_ms)
            return
        if upstream_status == 400:
            detail = upstream_error_detail(upstream_raw)
            message = "AI 服务拒绝了本次请求。" + (f"（{detail}）" if detail else "")
            self._error(400, message[:360], "relay_upstream_bad_request")
            log.warning("chat upstream_bad_request upstream_ms=%d", upstream_ms)
            return
        if upstream_status == 504:
            self._error(504, "AI 服务响应超时，请稍后重试。", "relay_upstream_timeout")
        else:
            self._error(502, "AI 服务暂时不可用，请稍后重试。", "relay_upstream_error")
        log.warning(
            "chat upstream_failed status=%s duration_ms=%d upstream_ms=%d images=%d",
            upstream_status,
            total_ms,
            upstream_ms,
            image_count,
        )


def main() -> None:
    logging.basicConfig(
        level=logging.INFO,
        format="%(asctime)s %(levelname)s %(message)s",
        stream=sys.stderr,
    )
    settings = Settings()
    if len(settings.app_token) < 24:
        # 启动即失败，避免无意中提供无保护或弱口令的代理。
        log.error("RELAY_APP_TOKEN 未设置或过短（至少 24 个字符），拒绝启动。")
        raise SystemExit(2)
    try:
        server = RelayServer((settings.host, settings.port), settings)
    except OSError as exc:
        log.error("无法监听 %s:%d：%s", settings.host, settings.port, exc.strerror or type(exc).__name__)
        raise SystemExit(1) from exc

    stop_started = threading.Event()

    def request_shutdown(signum: int, _frame: Any) -> None:
        if stop_started.is_set():
            return
        stop_started.set()
        log.info("received signal=%s, shutting down", signum)
        threading.Thread(target=server.shutdown, daemon=True).start()

    signal.signal(signal.SIGTERM, request_shutdown)
    signal.signal(signal.SIGINT, request_shutdown)
    log.info(
        "listening host=%s port=%d model=%s configured=%s",
        settings.host,
        settings.port,
        settings.model,
        bool(settings.api_key),
    )
    try:
        server.serve_forever(poll_interval=0.5)
    finally:
        server.server_close()
        log.info("stopped")


if __name__ == "__main__":
    main()
