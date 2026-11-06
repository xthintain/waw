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

# Refresh icon / desktop caches when tools exist
if command -v gtk-update-icon-cache >/dev/null 2>&1; then
  gtk-update-icon-cache -f -t "$HOME/.local/share/icons/hicolor" >/dev/null 2>&1 || true
fi
if command -v update-desktop-database >/dev/null 2>&1; then
  update-desktop-database "$HOME/.local/share/applications" >/dev/null 2>&1 || true
fi

echo "installed: $HOME/.local/bin/${APP_NAME}"
echo "desktop:   $DESKTOP_FILE"
echo "icons:     hicolor/*/apps/{${APP_NAME},${APP_ID}}.png"
