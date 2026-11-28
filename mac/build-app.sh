#!/bin/zsh
#
# build-app.sh: turns the Swift package in mac/AgentChatMac into a real
# double-clickable AgentChat.app and installs it in /Applications.
#
#   ./mac/build-app.sh            build + install to /Applications
#   ./mac/build-app.sh --no-install   build only (to mac/build/AgentChat.app)
#
# Why a script instead of an Xcode project: CLAUDE.md says we never generate
# .xcodeproj files by hand, and `swift build` only produces a bare executable.
# A macOS .app is just a folder with a fixed layout, so we assemble it here:
#
#   AgentChat.app/Contents/
#     Info.plist          name, bundle id, "menu-bar only" flag
#     MacOS/AgentChat     the compiled program
#     Resources/AppIcon.icns
#
# Rerun this after any change to the Mac app's code.

set -euo pipefail

HERE="${0:A:h}"                       # absolute path of this script's folder (zsh)
PACKAGE="$HERE/AgentChatMac"
OUT="$HERE/build"
APP="$OUT/AgentChat.app"
ICON_SOURCE="$HERE/../ios/AgentChat/AgentChat/Assets.xcassets/AppIcon.appiconset/AppIcon.png"

echo "→ Building (release)…"
swift build --package-path "$PACKAGE" -c release
BINARY="$(swift build --package-path "$PACKAGE" -c release --show-bin-path)/AgentChatMac"

echo "→ Assembling $APP"
rm -rf "$APP"
mkdir -p "$APP/Contents/MacOS" "$APP/Contents/Resources"
cp "$BINARY" "$APP/Contents/MacOS/AgentChat"

# The same icon as the iPhone app. macOS wants an .icns made from a folder
# of fixed sizes, which `sips` (resize) + `iconutil` (pack) produce.
ICONSET="$OUT/AppIcon.iconset"
rm -rf "$ICONSET" && mkdir -p "$ICONSET"
for size in 16 32 128 256 512; do
  sips -z $size $size "$ICON_SOURCE" --out "$ICONSET/icon_${size}x${size}.png" >/dev/null
  sips -z $((size * 2)) $((size * 2)) "$ICON_SOURCE" --out "$ICONSET/icon_${size}x${size}@2x.png" >/dev/null
done
iconutil -c icns "$ICONSET" -o "$APP/Contents/Resources/AppIcon.icns"
rm -rf "$ICONSET"

# LSUIElement = menu-bar app: no Dock icon, no app menu. (The code also sets
# this at launch, but declaring it here stops the Dock icon from flashing.)
cat > "$APP/Contents/Info.plist" <<'PLIST'
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleName</key><string>AgentChat</string>
  <key>CFBundleDisplayName</key><string>AgentChat</string>
  <key>CFBundleIdentifier</key><string>local.agentchat.mac</string>
  <key>CFBundleExecutable</key><string>AgentChat</string>
  <key>CFBundleIconFile</key><string>AppIcon</string>
  <key>CFBundlePackageType</key><string>APPL</string>
  <key>CFBundleShortVersionString</key><string>1.0</string>
  <key>CFBundleVersion</key><string>1</string>
  <key>LSMinimumSystemVersion</key><string>14.0</string>
  <key>LSUIElement</key><true/>
  <key>NSHighResolutionCapable</key><true/>
</dict>
</plist>
PLIST

# "Ad-hoc" signing (-s -): no Apple account needed. Apple Silicon Macs refuse
# to run unsigned code, and a stable signature lets macOS remember the app.
codesign --force --deep -s - "$APP"

if [[ "${1:-}" == "--no-install" ]]; then
  echo "✓ Built $APP"
  exit 0
fi

# Quit a running copy first, or the old one keeps the menu-bar icon.
osascript -e 'tell application id "local.agentchat.mac" to quit' >/dev/null 2>&1 || true
rm -rf /Applications/AgentChat.app
cp -R "$APP" /Applications/
echo "✓ Installed /Applications/AgentChat.app. Open it from Spotlight (⌘Space, \"AgentChat\")."
