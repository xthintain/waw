#!/usr/bin/env bash
# Install agent-desktop binary + desktop icon into the user profile.
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
BIN_SRC="$ROOT/src-tauri/target/release/WAW"
ICONS="$ROOT/src-tauri/icons"
APP_NAME="WAW"
# Must match tauri.conf.json `identifier` so Wayland docks resolve the icon.
APP_ID="com.waw.agent-desktop"

if [[ ! -x "$BIN_SRC" ]]; then
  # Fallbacks for older builds still named `agent-desktop` / `app`
  if [[ -x "$ROOT/src-tauri/target/release/agent-desktop" ]]; then
    BIN_SRC="$ROOT/src-tauri/target/release/agent-desktop"
  elif [[ -x "$ROOT/src-tauri/target/release/app" ]]; then
    BIN_SRC="$ROOT/src-tauri/target/release/app"
  else
    echo "missing release binary; run: pnpm tauri build" >&2
    exit 1
  fi
fi

mkdir -p "$HOME/.local/bin"
# Replace by RENAME, not by truncating the destination: the app is usually
# running while we reinstall, and writing into a live executable fails with
# ETXTBSY. rename(2) leaves the running process on its old inode and points the
# path at the new build, so no restart is forced at install time.
tmp="$HOME/.local/bin/.${APP_NAME}.new.$$"
trap 'rm -f "$tmp"' EXIT
install -m 755 "$BIN_SRC" "$tmp"
mv -f "$tmp" "$HOME/.local/bin/${APP_NAME}"
trap - EXIT

# Remove the previous agent-desktop name so the menu and PATH hold one program.
rm -f "$HOME/.local/bin/agent-desktop"
rm -f "$HOME/.local/share/applications/agent-desktop.desktop"
for icon in "$HOME"/.local/share/icons/hicolor/*/apps/agent-desktop.png; do
  [[ -e "$icon" ]] && rm -f "$icon"
done

# Freedesktop icon theme sizes — install under both names for WM class / app_id.
install_icon() {
  local size="$1" src="$2" name="$3"
  local dir="$HOME/.local/share/icons/hicolor/${size}/apps"
  mkdir -p "$dir"
  install -m 644 "$src" "$dir/${name}.png"
}

for name in "$APP_NAME" "$APP_ID"; do
  install_icon "32x32" "$ICONS/32x32.png" "$name"
  install_icon "128x128" "$ICONS/128x128.png" "$name"
  install_icon "256x256" "$ICONS/128x128@2x.png" "$name"
  mkdir -p "$HOME/.local/share/icons/hicolor/512x512/apps"
  install -m 644 "$ICONS/icon.png" "$HOME/.local/share/icons/hicolor/512x512/apps/${name}.png"
done

# Desktop entry keyed by reverse-DNS app id (Wayland). No friendly-name
# symlink: it showed up as a second identical application in the menu.
#
# Do NOT pin WEBKIT_DISABLE_DMABUF_RENDERER here: the app reads the choice from
# ~/.config/waw/desktop.json (设置 → 通用 → 硬件加速), and an Exec-level value
# would override it for every launch.
mkdir -p "$HOME/.local/share/applications"
DESKTOP_FILE="$HOME/.local/share/applications/${APP_ID}.desktop"
cat >"$DESKTOP_FILE" <<EOF
[Desktop Entry]
Categories=Development;Utility;
Comment=WAW agent desktop shell
Exec=$HOME/.local/bin/${APP_NAME}
Icon=${APP_ID}
Name=${APP_NAME}
Terminal=false
Type=Application
StartupNotify=true
StartupWMClass=${APP_NAME}
EOF

# ---- self-contained host bundle (A-03) ------------------------------------
# The binary alone is a shell: it needs the TUI host. Install a compiled bundle
# next to it (plain node + production node_modules) so moving the repo, clearing
# node_modules or copying the binary to another machine still works.
HOST_BUNDLE="${WAW_HOST_BUNDLE_DIR:-$HOME/.local/share/waw/host}"
if [[ "${WAW_SKIP_HOST_BUNDLE:-0}" != "1" ]]; then
  if command -v node >/dev/null 2>&1 && command -v pnpm >/dev/null 2>&1; then
    if ! node "$ROOT/scripts/pack-tui-host.mjs" "$HOST_BUNDLE"; then
      echo "warning: host bundle failed; the installed binary will fall back to the source tree" >&2
    fi
  else
    echo "warning: node/pnpm not found; skipping host bundle (binary falls back to the source tree)" >&2
  fi
fi

# ---- out-of-bundle runtime artifacts --------------------------------------
# bdy-core and waw-remote-agent are deliberately NOT part of the app bundle:
# they are built here and installed beside it, so a rebuilt binary never
# requires repackaging the app. Resolution in the host is checkout first, then
# $WAW_EXTRAS_DIR. No desktop plugin ships here — install one into
# ~/.waw/tui/plugins/ when you want it.
EXTRAS_DIR="${WAW_EXTRAS_DIR:-$HOME/.local/share/waw/extras}"
if [[ "${WAW_SKIP_EXTRAS:-0}" != "1" ]]; then
  if command -v node >/dev/null 2>&1 && command -v pnpm >/dev/null 2>&1; then
    if ! node "$ROOT/scripts/install-extras.mjs"; then
      echo "warning: extras install failed; remote workspaces and the project timeline stay unavailable" >&2
    fi
  else
    echo "warning: node/pnpm not found; skipping extras (the binary falls back to the source tree)" >&2
  fi
fi

# Install manifest (F-02): what was installed, from which commit, and the hash
# to compare against when a later bug report says "I already reinstalled".
VERSION="$(node -e "process.stdout.write(require('$ROOT/src-tauri/tauri.conf.json').version)" 2>/dev/null || echo unknown)"
COMMIT="$(git -C "$ROOT/../.." rev-parse --short HEAD 2>/dev/null || echo unknown)"
SHA="$(sha256sum "$HOME/.local/bin/${APP_NAME}" | cut -d' ' -f1)"
BUNDLE_STAMP="$(cat "$HOST_BUNDLE/host-bundle.json" 2>/dev/null || echo '{}')"
EXTRAS_STAMP="$(cat "$EXTRAS_DIR/extras.json" 2>/dev/null || echo '{}')"
mkdir -p "$HOME/.local/share/waw"
node - "$VERSION" "$COMMIT" "$SHA" "$BUNDLE_STAMP" "$EXTRAS_STAMP" >"$HOME/.local/share/waw/install.json" <<'NODE'
const [version, commit, sha256, bundleJson, extrasJson] = process.argv.slice(2)
const parse = (value) => {
  try { return JSON.parse(value) } catch { return null }
}
process.stdout.write(
  JSON.stringify(
    {
      version,
      commit,
      sha256,
      installedAt: new Date().toISOString(),
      hostBundle: parse(bundleJson),
      extras: parse(extrasJson),
    },
    null,
    2,
  ) + '\n',
)
NODE

# Refresh icon / desktop caches when tools exist
if command -v gtk-update-icon-cache >/dev/null 2>&1; then
  gtk-update-icon-cache -f -t "$HOME/.local/share/icons/hicolor" >/dev/null 2>&1 || true
fi
if command -v update-desktop-database >/dev/null 2>&1; then
  update-desktop-database "$HOME/.local/share/applications" >/dev/null 2>&1 || true
fi

echo "installed: $HOME/.local/bin/${APP_NAME}"
echo "version:   ${VERSION} (${COMMIT}) sha256 ${SHA:0:12}"
echo "host:      ${HOST_BUNDLE} $( [[ -f "$HOST_BUNDLE/host-bundle.json" ]] && echo '(bundled)' || echo '(source tree fallback)')"
echo "extras:    ${EXTRAS_DIR} $( [[ -f "$EXTRAS_DIR/extras.json" ]] && echo '(native binaries)' || echo '(missing)')"
echo "manifest:  $HOME/.local/share/waw/install.json"
echo "desktop:   $DESKTOP_FILE"
echo "icons:     hicolor/*/apps/{${APP_NAME},${APP_ID}}.png"
