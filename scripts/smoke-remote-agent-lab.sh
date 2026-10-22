#!/usr/bin/env bash
# Spin up a local SSH container and smoke-test remote-agent shell/fs via RPC.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
KEY="${HOME}/.ssh/waw_remote_lab"
KNOWN="${HOME}/.ssh/waw_remote_lab.known"
NAME=waw-remote-lab
PORT=2222

if [[ ! -f "$KEY" ]]; then
  ssh-keygen -t ed25519 -N '' -f "$KEY" -C waw-remote-lab >/dev/null
fi

if ! grep -q '^Host waw-remote-lab$' "${HOME}/.ssh/config" 2>/dev/null; then
  cat >> "${HOME}/.ssh/config" <<EOF

Host waw-remote-lab
  HostName 127.0.0.1
  Port ${PORT}
  User agent
  IdentityFile ${KEY}
  IdentitiesOnly yes
  StrictHostKeyChecking accept-new
  UserKnownHostsFile ${KNOWN}
EOF
fi

if ! docker ps --format '{{.Names}}' | grep -qx "$NAME"; then
  docker rm -f "$NAME" >/dev/null 2>&1 || true
  PUB="$(cat "${KEY}.pub")"
  docker run -d --name "$NAME" -p "127.0.0.1:${PORT}:22" -e "PUBKEY=${PUB}" ubuntu:24.04 \
    bash -lc '
      set -e
      export DEBIAN_FRONTEND=noninteractive
      apt-get update -qq
      apt-get install -y -qq openssh-server python3 ca-certificates >/dev/null
      mkdir -p /var/run/sshd /workspace
      id agent >/dev/null 2>&1 || useradd -m -s /bin/bash agent
      chown -R agent:agent /home/agent /workspace
      mkdir -p /home/agent/.ssh
      printf "%s\n" "$PUBKEY" > /home/agent/.ssh/authorized_keys
      chmod 700 /home/agent/.ssh
      chmod 600 /home/agent/.ssh/authorized_keys
      chown -R agent:agent /home/agent
      sed -i "s/^#\?PasswordAuthentication.*/PasswordAuthentication no/" /etc/ssh/sshd_config
      sed -i "s/^#\?PubkeyAuthentication.*/PubkeyAuthentication yes/" /etc/ssh/sshd_config
      echo "PermitRootLogin no" >> /etc/ssh/sshd_config
      echo ready > /workspace/LAB_READY
      chown agent:agent /workspace/LAB_READY
      exec /usr/sbin/sshd -D -e
    '
fi

for _ in $(seq 1 60); do
  if ssh -o BatchMode=yes -o ConnectTimeout=2 waw-remote-lab -- 'test -f /workspace/LAB_READY' 2>/dev/null; then
    break
  fi
  sleep 1
done
ssh -o BatchMode=yes waw-remote-lab -- 'test -f /workspace/LAB_READY'
# home must stay writable for ~/.waw/bin install
docker exec -u root "$NAME" chown -R agent:agent /home/agent /workspace >/dev/null

test -x "$ROOT/native/waw-remote-agent/dist/waw-remote-agent" || bash "$ROOT/native/waw-remote-agent/build.sh"

node "$ROOT/scripts/smoke-remote-agent-lab.mjs"
