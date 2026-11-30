#!/bin/bash
# Build dist/macos/Reddilert.app from scripts/macos/ReddilertBar.swift.
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd -P)"
REPO_ROOT="$(cd "$SCRIPT_DIR/../.." && pwd -P)"
OUT_DIR="$REPO_ROOT/dist/macos"
APP="$OUT_DIR/Reddilert.app"

if [[ "$(uname -s)" != "Darwin" ]]; then
  echo "error: build-app.sh only runs on macOS." >&2
  exit 1
fi

if ! command -v node >/dev/null 2>&1; then
  echo "error: node not found in PATH." >&2
  exit 1
fi
NODE_PATH="$(command -v node)"

if ! command -v swiftc >/dev/null 2>&1; then
  echo "error: swiftc not found. Install the Xcode command line tools with: xcode-select --install" >&2
  exit 1
fi

ARCH="$(uname -m)"
rm -rf "$APP"
mkdir -p "$APP/Contents/MacOS" "$APP/Contents/Resources"

echo "Compiling ReddilertBar.swift (arch $ARCH)…"
swiftc -O \
  -target "${ARCH}-apple-macosx12.0" \
  -framework AppKit \
  -o "$APP/Contents/MacOS/Reddilert" \
  "$SCRIPT_DIR/ReddilertBar.swift"

cat > "$APP/Contents/Info.plist" <<'PLIST'
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleExecutable</key>
  <string>Reddilert</string>
  <key>CFBundleIdentifier</key>
  <string>com.reddilert.menubar</string>
  <key>CFBundleName</key>
  <string>Reddilert</string>
  <key>CFBundlePackageType</key>
  <string>APPL</string>
  <key>CFBundleShortVersionString</key>
  <string>0.1.0</string>
  <key>LSMinimumSystemVersion</key>
  <string>12.0</string>
  <key>LSUIElement</key>
  <true/>
  <key>NSHighResolutionCapable</key>
  <true/>
  <key>NSPrincipalClass</key>
  <string>NSApplication</string>
</dict>
</plist>
PLIST

printf '%s\n' "$REPO_ROOT" > "$APP/Contents/Resources/repo.path"
printf '%s\n' "$NODE_PATH" > "$APP/Contents/Resources/node.path"

chmod +x "$APP/Contents/MacOS/Reddilert"

echo "Codesigning (ad-hoc)…"
codesign --force --sign - "$APP" >/dev/null

echo "Built $APP"
echo "  repo: $REPO_ROOT"
echo "  node: $NODE_PATH"
