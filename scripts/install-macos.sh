#!/bin/bash
# Install the Reddilert menu bar app as a per-user LaunchAgent.
#
# Usage: bash scripts/install-macos.sh [--no-start]
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd -P)"
REPO_ROOT="$(cd "$SCRIPT_DIR/.." && pwd -P)"
LABEL="com.reddilert.menubar"
BUILD_APP="$REPO_ROOT/dist/macos/Reddilert.app"
APP="$HOME/Applications/Reddilert.app"
PLIST="$HOME/Library/LaunchAgents/$LABEL.plist"
LOG_DIR="$HOME/Library/Logs/Reddilert"
UID_NUM="$(id -u)"

START=1
for argument in "$@"; do
  case "$argument" in
    --no-start) START=0 ;;
    -h|--help)
      echo "Usage: bash scripts/install-macos.sh [--no-start]"
      echo "Installs the Reddilert menu bar app and LaunchAgent. --no-start skips loading it."
      exit 0
      ;;
    *)
      echo "error: unknown argument: $argument" >&2
      exit 2
      ;;
  esac
done

fail() {
  echo "error: $*" >&2
  exit 1
}

# pgrep/pkill -f match an extended regular expression, so a home directory
# containing a metacharacter (+, [, ., $) would break the match or make pkill
# hit unrelated processes. Escape the pattern to match literally.
escape_ere() {
  printf '%s' "$1" | sed 's/[][\\.^$*+?(){}|]/\\&/g'
}
APP_PATTERN="$(escape_ere "$APP/Contents/MacOS/Reddilert")"

[[ "$(uname -s)" == "Darwin" ]] || fail "install-macos.sh only runs on macOS."

command -v node >/dev/null 2>&1 || fail "node not found in PATH. Install Node.js 24 or newer."
NODE_BIN="$(command -v node)"
NODE_VERSION="$("$NODE_BIN" -p 'process.versions.node')"
NODE_MAJOR="${NODE_VERSION%%.*}"
if ! [[ "$NODE_MAJOR" =~ ^[0-9]+$ ]] || (( NODE_MAJOR < 24 )); then
  fail "Node.js 24 or newer is required (found $NODE_VERSION at $NODE_BIN)."
fi

[[ -d "$REPO_ROOT/node_modules/nodemailer" ]] ||
  fail "node_modules/nodemailer is missing. Run 'npm install' in $REPO_ROOT first."

command -v swiftc >/dev/null 2>&1 ||
  fail "swiftc not found. Install the Xcode command line tools with: xcode-select --install"

echo "Building Reddilert.app…"
bash "$REPO_ROOT/scripts/macos/build-app.sh"

echo "Installing to ${APP}…"
mkdir -p "$HOME/Applications"
rm -rf "$APP"
ditto "$BUILD_APP" "$APP"

echo "Creating log directory ${LOG_DIR}…"
mkdir -p "$LOG_DIR"
touch "$LOG_DIR/server.log" "$LOG_DIR/menubar.log" "$LOG_DIR/menubar.err.log"
chmod 700 "$LOG_DIR"
chmod 600 "$LOG_DIR/server.log" "$LOG_DIR/menubar.log" "$LOG_DIR/menubar.err.log"

xml_escape() {
  local value="$1"
  value="${value//&/&amp;}"
  value="${value//</&lt;}"
  value="${value//>/&gt;}"
  value="${value//\"/&quot;}"
  printf '%s' "$value"
}

APP_XML="$(xml_escape "$APP")"
LOG_DIR_XML="$(xml_escape "$LOG_DIR")"

echo "Writing LaunchAgent ${PLIST}…"
mkdir -p "$(dirname "$PLIST")"
cat > "$PLIST" <<PLIST_EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>$LABEL</string>
  <key>ProgramArguments</key>
  <array>
    <string>$APP_XML/Contents/MacOS/Reddilert</string>
  </array>
  <key>RunAtLoad</key>
  <true/>
  <key>KeepAlive</key>
  <dict>
    <key>SuccessfulExit</key>
    <false/>
  </dict>
  <key>LimitLoadToSessionType</key>
  <string>Aqua</string>
  <key>ProcessType</key>
  <string>Interactive</string>
  <key>AbandonProcessGroup</key>
  <false/>
  <key>Umask</key>
  <integer>63</integer>
  <key>StandardOutPath</key>
  <string>$LOG_DIR_XML/menubar.log</string>
  <key>StandardErrorPath</key>
  <string>$LOG_DIR_XML/menubar.err.log</string>
</dict>
</plist>
PLIST_EOF
chmod 644 "$PLIST"

# Clear a disabled override left behind by System Settings or a previous
# launchctl disable; otherwise a reinstall writes the plist but never starts it.
launchctl enable "gui/$UID_NUM/$LABEL" >/dev/null 2>&1 || true

if [[ "$START" -eq 1 ]]; then
  echo "Loading LaunchAgent…"
  launchctl bootout "gui/$UID_NUM" "$PLIST" >/dev/null 2>&1 || true
  launchctl bootout "gui/$UID_NUM/$LABEL" >/dev/null 2>&1 || true

  # Let any previously running copy release the single-instance lock before
  # launchd starts the fresh one; otherwise the new copy would immediately quit.
  for _ in $(seq 1 40); do
    pgrep -f "$APP_PATTERN" >/dev/null 2>&1 || break
    sleep 0.25
  done
  if pgrep -f "$APP_PATTERN" >/dev/null 2>&1; then
    pkill -TERM -f "$APP_PATTERN" >/dev/null 2>&1 || true
    for _ in $(seq 1 40); do
      pgrep -f "$APP_PATTERN" >/dev/null 2>&1 || break
      sleep 0.25
    done
  fi

  launchctl bootstrap "gui/$UID_NUM" "$PLIST"
else
  echo "Skipping start (--no-start). Load it later with:"
  echo "  launchctl bootstrap gui/$UID_NUM \"$PLIST\""
fi

echo
echo "Reddilert is installed."
echo "  App:   $APP"
echo "  Plist: $PLIST"
echo "  Logs:  $LOG_DIR/server.log, menubar.log, menubar.err.log"
if [[ "$START" -eq 1 ]]; then
  echo "The Reddilert icon is now in the menu bar (no Dock icon)."
else
  echo "The Reddilert icon will appear in the menu bar (no Dock icon) when the agent is loaded."
fi
