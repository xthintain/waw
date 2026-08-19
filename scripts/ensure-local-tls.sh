#!/usr/bin/env bash
# 为本机域名生成 TLS 证书（优先 mkcert 浏览器信任，否则 openssl 自签）。
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
DOMAIN="${WAW_DOMAIN:-web-agent.x.nova.com}"
TLS_DIR="$ROOT/.waw/tls/${DOMAIN}"

mkdir -p "$TLS_DIR"

reuse_existing() {
  if [[ ! -f "$TLS_DIR/fullchain.pem" || ! -f "$TLS_DIR/privkey.pem" ]]; then
    return 1
  fi
  if ! openssl x509 -in "$TLS_DIR/fullchain.pem" -noout -checkend 86400 >/dev/null 2>&1; then
    echo "[tls] existing cert expires within 24h, regenerating"
    return 1
  fi
  # mkcert 的 Subject 往往是 O=mkcert…，域名只在 SAN；用整证文本匹配，勿只查 subject
  local text
  text="$(openssl x509 -in "$TLS_DIR/fullchain.pem" -noout -text 2>/dev/null || true)"
  if [[ "$text" != *"$DOMAIN"* ]]; then
    echo "[tls] existing cert missing ${DOMAIN} (CN/SAN), regenerating"
    return 1
  fi
  echo "[tls] reuse $TLS_DIR"
  return 0
}

if reuse_existing; then
  exit 0
fi

if command -v mkcert >/dev/null 2>&1; then
  echo "[tls] mkcert for ${DOMAIN} (install local CA if needed)..."
  if ! mkcert -install >/dev/null 2>&1; then
    sudo mkcert -install
  fi
  mkcert -cert-file "$TLS_DIR/fullchain.pem" -key-file "$TLS_DIR/privkey.pem" "$DOMAIN"
  echo "[tls] mkcert done → browser-trusted on this machine"
  exit 0
fi

echo "[tls] mkcert not found; openssl self-signed for ${DOMAIN}"
openssl req -x509 -nodes -days 825 -newkey rsa:2048 \
  -keyout "$TLS_DIR/privkey.pem" \
  -out "$TLS_DIR/fullchain.pem" \
  -subj "/CN=${DOMAIN}" \
  -addext "subjectAltName=DNS:${DOMAIN}"
echo "[tls] self-signed done (import fullchain.pem to trust, or: apt install mkcert && redeploy)"
