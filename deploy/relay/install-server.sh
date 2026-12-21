#!/usr/bin/env bash
# 在全新 Ubuntu 22.04/24.04 ECS 上安装 WindowRecipe 中转服务（需 root）。
# 前置：本目录所有文件已上传，/etc/windowrecipe-relay.env 已就位（chmod 600）。
# 用法：DOMAIN=47.86.230.101.sslip.io bash install-server.sh
set -euo pipefail

DOMAIN="${DOMAIN:-47.86.230.101.sslip.io}"
APP_DIR="/opt/windowrecipe-relay"
ENV_FILE="/etc/windowrecipe-relay.env"
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

if [ "$(id -u)" -ne 0 ]; then
  echo "请用 root 运行本脚本。" >&2
  exit 1
fi
if [ ! -f "$SCRIPT_DIR/relay.py" ] || [ ! -f "$SCRIPT_DIR/windowrecipe-relay.service" ] || [ ! -f "$SCRIPT_DIR/nginx-windowrecipe-relay.conf" ]; then
  echo "缺少部署文件，请在 deploy/relay 目录的完整副本中运行。" >&2
  exit 1
fi
if [ ! -f "$ENV_FILE" ]; then
  echo "缺少 $ENV_FILE，请先准备环境变量文件。" >&2
  exit 1
fi
if grep -q '^RELAY_APP_TOKEN=$' "$ENV_FILE" || ! grep -q '^RELAY_APP_TOKEN=.\{24,\}' "$ENV_FILE"; then
  echo "$ENV_FILE 中的 RELAY_APP_TOKEN 未设置或少于 24 个字符。" >&2
  exit 1
fi

export DEBIAN_FRONTEND=noninteractive
apt-get update -y
apt-get install -y --no-install-recommends nginx certbot python3-certbot-nginx ca-certificates curl

install -d -m 755 "$APP_DIR"
install -m 644 "$SCRIPT_DIR/relay.py" "$APP_DIR/relay.py"
install -m 644 "$SCRIPT_DIR/windowrecipe-relay.service" /etc/systemd/system/windowrecipe-relay.service
chmod 600 "$ENV_FILE"

sed "s/__DOMAIN__/${DOMAIN}/g" "$SCRIPT_DIR/nginx-windowrecipe-relay.conf" > /etc/nginx/sites-available/windowrecipe-relay.conf
ln -sfn /etc/nginx/sites-available/windowrecipe-relay.conf /etc/nginx/sites-enabled/windowrecipe-relay.conf
rm -f /etc/nginx/sites-enabled/default
nginx -t
systemctl enable --now nginx
systemctl reload nginx

# 只允许密钥登录 root，禁止口令登录。
cat > /etc/ssh/sshd_config.d/00-windowrecipe.conf <<'SSHD'
PermitRootLogin prohibit-password
PasswordAuthentication no
KbdInteractiveAuthentication no
PubkeyAuthentication yes
SSHD
chmod 600 /etc/ssh/sshd_config.d/00-windowrecipe.conf
sshd -t
systemctl reload ssh 2>/dev/null || systemctl reload sshd

systemctl daemon-reload
systemctl enable --now windowrecipe-relay

# systemd 启动是异步的：等待中转服务真正开始监听（最多约 15 秒）。
relay_ready=0
for _ in $(seq 1 30); do
  if curl -fsS --max-time 2 http://127.0.0.1:8787/healthz >/dev/null 2>&1; then
    relay_ready=1
    break
  fi
  sleep 0.5
done
if [ "$relay_ready" -ne 1 ]; then
  echo "windowrecipe-relay 未能就绪，最近日志：" >&2
  journalctl -u windowrecipe-relay -n 20 --no-pager >&2 || true
  exit 1
fi

# 首次申请证书；已有证书时可重复执行。
certbot --nginx -d "$DOMAIN" --non-interactive --agree-tos --register-unsafely-without-email --redirect --keep-until-expiring
nginx -t
systemctl reload nginx

echo "本机健康检查：$(curl -fsS http://127.0.0.1:8787/healthz)"
echo "HTTPS 健康检查：$(curl -fsS "https://${DOMAIN}/healthz")"
echo "部署完成。"
