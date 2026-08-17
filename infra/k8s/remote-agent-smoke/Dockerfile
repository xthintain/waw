# 冒烟用：预装 waw-remote-agent，出站 dial 控制面 WS。
# build context: 仓库根目录
#   docker build -f infra/k8s/remote-agent-smoke/Dockerfile -t waw-remote-agent:smoke .
FROM debian:bookworm-slim

RUN apt-get update \
  && apt-get install -y --no-install-recommends ca-certificates \
  && rm -rf /var/lib/apt/lists/* \
  && useradd --create-home --uid 10001 --shell /usr/sbin/nologin waw \
  && mkdir -p /workspace /usr/local/bin

COPY native/waw-remote-agent/dist/waw-remote-agent-linux-amd64 /usr/local/bin/waw-remote-agent
RUN chmod 755 /usr/local/bin/waw-remote-agent \
  && chown -R waw:waw /workspace

USER waw
WORKDIR /workspace

ENV WAW_AGENT_ID=smoke-pod-1 \
    WAW_WORKSPACE=/workspace \
    WAW_DIAL_WS=ws://host.minikube.internal:3001/remote-agent \
    WAW_TOKEN=

ENTRYPOINT ["/bin/sh", "-c", "exec /usr/local/bin/waw-remote-agent --workspace \"$WAW_WORKSPACE\" --token \"$WAW_TOKEN\" --agent-id \"$WAW_AGENT_ID\" --dial-ws \"$WAW_DIAL_WS\""]
