#!/usr/bin/env bash
# 构建 strip 后的二进制到 dist/
#
# 默认同时产出本机用的 linux/amd64 与「从 Linux 连 Windows 远端」需要的
# windows/amd64 `.exe`。SSH 桥接按远端 OS 选择上传哪一份
# （desktop/agent-desktop/src/plugins/remote-bridge.mjs 的 localBinary）。
# 只想要一个目标时：WAW_REMOTE_TARGETS=linux/amd64。
set -euo pipefail
ROOT="$(cd "$(dirname "$0")" && pwd)"
export PATH="${PATH}:/usr/local/go/bin"
mkdir -p "$ROOT/dist"
cd "$ROOT"
export CGO_ENABLED=0
: "${WAW_REMOTE_TARGETS:=linux/amd64,windows/amd64}"

IFS=',' read -r -a targets <<< "$WAW_REMOTE_TARGETS"
for target in "${targets[@]}"; do
  goos="${target%%/*}"
  goarch="${target##*/}"
  out="dist/waw-remote-agent-${goos}-${goarch}"
  [[ "$goos" == "windows" ]] && out="${out}.exe"
  GOOS="$goos" GOARCH="$goarch" go build -trimpath -ldflags='-s -w' -o "$out" .
  # 历史约定：linux 产物同时落成不带后缀的 dist/waw-remote-agent，
  # smoke / e2e / 宿主默认路径都按这个名字找。
  if [[ "$goos" == "linux" ]]; then
    cp -f "$out" dist/waw-remote-agent
  fi
  if [[ "$goos" == "windows" && "$(go env GOHOSTOS)" == "windows" ]]; then
    cp -f "$out" dist/waw-remote-agent.exe
  fi
  echo "built $ROOT/$out"
done
