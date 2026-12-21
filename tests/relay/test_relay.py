"""Relay 单元测试：不访问真实外网，全部使用进程内假上游。"""

from __future__ import annotations

import http.client
import importlib.util
import json
import os
import threading
import unittest
from pathlib import Path
from unittest import mock

ROOT = Path(__file__).resolve().parents[2]
spec = importlib.util.spec_from_file_location("windowrecipe_relay", ROOT / "deploy" / "relay" / "relay.py")
assert spec and spec.loader
relay = importlib.util.module_from_spec(spec)
spec.loader.exec_module(relay)

APP_TOKEN = "t" * 32
FAKE_KEY_BYTES = b'{"ok":true}'
FAKE_KEY = FAKE_KEY_BYTES.decode()


class RelayTestCase(unittest.TestCase):
    def setUp(self) -> None:
        self.env = mock.patch.dict(
            os.environ,
            {
                "RELAY_HOST": "127.0.0.1",
                "RELAY_PORT": "0",
                "UPSTREAM_MODEL": "deepseek-flash-server",
                "UPSTREAM_BASE_URL": "https://upstream.invalid/chat/completions",
                "DEEPSEEK_API_KEY": FAKE_KEY,
                "RELAY_APP_TOKEN": APP_TOKEN,
                "MAX_BODY_MB": "1",
                "MAX_RPM": "40",
                "MAX_DAILY": "600",
                "MAX_CONCURRENCY": "3",
                "MAX_OUTPUT_TOKENS": "4096",
                "UPSTREAM_TIMEOUT_SECONDS": "5",
            },
            clear=False,
        )
        self.env.start()
        self.upstream_calls: list[dict] = []
        self.upstream_result: tuple[int, bytes, dict[str, str]] = (
            200,
            b'{"id":"cmpl-test","choices":[{"message":{"content":"{\\"ok\\":true}"}}]}',
            {"content-type": "application/json"},
        )

        def fake_upstream(payload, settings):  # type: ignore[no-untyped-def]
            self.upstream_calls.append(payload)
            return self.upstream_result

        self.upstream_patch = mock.patch.object(relay, "call_upstream", side_effect=fake_upstream)
        self.upstream_patch.start()
        self.settings = relay.Settings()
        self.server = relay.RelayServer(("127.0.0.1", 0), self.settings)
        self.port = self.server.server_address[1]
        self.thread = threading.Thread(
            target=self.server.serve_forever, kwargs={"poll_interval": 0.02}, daemon=True
        )
        self.thread.start()

    def tearDown(self) -> None:
        self.server.shutdown()
        self.server.server_close()
        self.thread.join(timeout=3)
        self.upstream_patch.stop()
        self.env.stop()

    def request(self, path: str, body: dict | None = None, token: str | None = APP_TOKEN, method: str = "POST"):
        raw = json.dumps(body or {}).encode("utf-8")
        headers = {"Content-Type": "application/json"}
        if token is not None:
            headers["Authorization"] = f"Bearer {token}"
        conn = http.client.HTTPConnection("127.0.0.1", self.port, timeout=5)
        conn.request(method, path, body=raw if method == "POST" else None, headers=headers)
        resp = conn.getresponse()
        data = resp.read()
        result = resp.status, {k.lower(): v for k, v in resp.getheaders()}, data
        conn.close()
        return result

    def chat(self, payload: dict, token: str | None = APP_TOKEN):
        return self.request("/v1/chat/completions", payload, token=token)

    @staticmethod
    def message(text: str = "你好") -> dict:
        return {"messages": [{"role": "user", "content": text}]}

    def test_healthz_and_no_secret_leak(self) -> None:
        status, headers, data = self.request("/healthz", method="GET", token=None)
        self.assertEqual(status, 200)
        self.assertEqual(headers.get("cache-control"), "no-store")
        obj = json.loads(data)
        self.assertTrue(obj["ok"])
        self.assertEqual(obj["service"], "windowrecipe-relay")
        self.assertTrue(obj["configured"])
        self.assertEqual(obj["model"], "deepseek-flash-server")
        self.assertNotIn("sk-test-secret-key", data.decode())
        self.assertNotIn(APP_TOKEN, data.decode())
        self.assertNotIn("accessToken", obj)

    def test_unknown_get_path_404(self) -> None:
        status, _, _ = self.request("/", method="GET", token=None)
        self.assertEqual(status, 404)

    def test_auth_required(self) -> None:
        for token in (None, "wrong-token"):
            status, _, data = self.chat(self.message(), token=token)
            self.assertEqual(status, 401)
            self.assertEqual(json.loads(data)["error"]["code"], "invalid_app_token")
        self.assertEqual(self.upstream_calls, [])

    def test_success_forces_model_and_whitelists_fields(self) -> None:
        payload = {
            **self.message("写一句说明"),
            "model": "attacker-model",
            "temperature": 0.2,
            "max_tokens": 99999,
            "response_format": {"type": "json_object"},
            "top_p": 0.9,
            "stream": False,
            "tools": [{"type": "function", "function": {"name": "evil"}}],
            "user": "tracking-id",
        }
        status, headers, data = self.chat(payload)
        self.assertEqual(status, 200)
        self.assertEqual(headers.get("content-type"), "application/json")
        self.assertIn(b"cmpl-test", data)
        self.assertEqual(len(self.upstream_calls), 1)
        sent = self.upstream_calls[0]
        self.assertEqual(sent["model"], "deepseek-flash-server")
        self.assertEqual(sent["max_tokens"], 4096)
        self.assertEqual(sent["temperature"], 0.2)
        self.assertEqual(sent["response_format"], {"type": "json_object"})
        self.assertNotIn("tools", sent)
        self.assertNotIn("user", sent)
        self.assertIs(sent["stream"], False)

    def test_image_data_url_allowed_in_user_message(self) -> None:
        payload = {
            "messages": [
                {
                    "role": "user",
                    "content": [
                        {"type": "text", "text": "这张截图里是什么？"},
                        {
                            "type": "image_url",
                            "image_url": {"url": "data:image/png;base64,iVBORw0KGgo=", "detail": "high"},
                        },
                    ],
                }
            ]
        }
        status, _, _ = self.chat(payload)
        self.assertEqual(status, 200)
        sent = self.upstream_calls[0]
        parts = sent["messages"][0]["content"]
        self.assertEqual(parts[0], {"type": "text", "text": "这张截图里是什么？"})
        self.assertEqual(parts[1]["image_url"]["detail"], "high")

    def test_image_rejected_outside_user_or_non_data_url(self) -> None:
        cases = [
            {"messages": [{"role": "system", "content": [{"type": "image_url", "image_url": {"url": "data:image/png;base64,AA=="}}]}]},
            {"messages": [{"role": "user", "content": [{"type": "image_url", "image_url": {"url": "https://example.com/a.png"}}]}]},
            {"messages": [{"role": "user", "content": [{"type": "input_file", "file_id": "x"}]}]},
        ]
        for payload in cases:
            status, _, data = self.chat(payload)
            self.assertEqual(status, 400, data)
            self.assertEqual(json.loads(data)["error"]["code"], "invalid_request")
        self.assertEqual(self.upstream_calls, [])

    def test_stream_and_bad_response_format_rejected(self) -> None:
        for extra in ({"stream": True}, {"response_format": {"type": "text"}}, {"messages": []}):
            status, _, _ = self.chat({**self.message(), **extra})
            self.assertEqual(status, 400)
        self.assertEqual(self.upstream_calls, [])

    def test_not_configured_returns_503(self) -> None:
        object.__setattr__(self.settings, "api_key", "")
        status, _, data = self.chat(self.message())
        self.assertEqual(status, 503)
        self.assertEqual(json.loads(data)["error"]["code"], "relay_not_configured")
        self.assertEqual(self.upstream_calls, [])

    def test_upstream_error_mapping(self) -> None:
        self.upstream_result = (
            401,
            b'{"error":{"message":"bad upstream key sk-test-secret-key"}}',
            {"content-type": "application/json"},
        )
        status, _, data = self.chat(self.message())
        self.assertEqual(status, 502)
        self.assertEqual(json.loads(data)["error"]["code"], "relay_upstream_auth")
        self.assertNotIn(b"sk-test-secret-key", data)

        self.upstream_result = (429, b'{"error":{"message":"slow down"}}', {"retry-after": "7"})
        status, headers, data = self.chat(self.message())
        self.assertEqual(status, 429)
        self.assertEqual(json.loads(data)["error"]["code"], "relay_upstream_rate_limited")
        self.assertEqual(headers.get("retry-after"), "7")

        self.upstream_result = (500, b'{"error":{"message":"internal"}}', {})
        status, _, data = self.chat(self.message())
        self.assertEqual(status, 502)
        self.assertEqual(json.loads(data)["error"]["code"], "relay_upstream_error")

        self.upstream_result = (400, b'{"error":{"message":"bad json schema"}}', {})
        status, _, data = self.chat(self.message())
        self.assertEqual(status, 400)
        err = json.loads(data)["error"]
        self.assertEqual(err["code"], "relay_upstream_bad_request")
        self.assertIn("bad json schema", err["message"])

        self.upstream_result = (504, b"", {})
        status, _, data = self.chat(self.message())
        self.assertEqual(status, 504)
        self.assertEqual(json.loads(data)["error"]["code"], "relay_upstream_timeout")

    def test_body_too_large_returns_413(self) -> None:
        big = {"messages": [{"role": "user", "content": "x" * (1024 * 1024 + 100)}]}
        status, _, data = self.chat(big)
        self.assertEqual(status, 413)
        self.assertEqual(json.loads(data)["error"]["code"], "payload_too_large")
        self.assertEqual(self.upstream_calls, [])

    def test_minute_rate_limit_counts_only_valid_requests(self) -> None:
        self.server.limiter.max_rpm = 2
        self.assertEqual(self.chat(self.message())[0], 200)
        self.assertEqual(self.chat(self.message())[0], 200)
        status, headers, data = self.chat(self.message())
        self.assertEqual(status, 429)
        self.assertEqual(json.loads(data)["error"]["code"], "relay_rate_limited")
        self.assertEqual(headers.get("retry-after"), "5")
        self.assertEqual(len(self.upstream_calls), 2)

    def test_bad_json_returns_400(self) -> None:
        conn = http.client.HTTPConnection("127.0.0.1", self.port, timeout=5)
        conn.request(
            "POST",
            "/v1/chat/completions",
            body=b"{not json",
            headers={"Content-Type": "application/json", "Authorization": f"Bearer {APP_TOKEN}"},
        )
        resp = conn.getresponse()
        data = resp.read()
        conn.close()
        self.assertEqual(resp.status, 400)
        self.assertEqual(json.loads(data)["error"]["code"], "invalid_request")


if __name__ == "__main__":
    unittest.main()
