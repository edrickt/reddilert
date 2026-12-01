#!/bin/bash
# Uninstall the Reddilert menu bar app and its LaunchAgent.
# Leaves data/ in the repository and the logs in ~/Library/Logs/Reddilert.
set -euo pipefail

LABEL="com.reddilert.menubar"
APP="$HOME/Applications/Reddilert.app"
PLIST="$HOME/Library/LaunchAgents/$LABEL.plist"
LOG_DIR="$HOME/Library/Logs/Reddilert"
UID_NUM="$(id -u)"

# pgrep/pkill -f match an extended regular expression, so a home directory
# containing a metacharacter (+, [, ., $) would break the match or make pkill
# hit unrelated processes. Escape the pattern to match literally.
escape_ere() {
  printf '%s' "$1" | sed 's/[][\\.^$*+?(){}|]/\\&/g'
}
APP_PATTERN="$(escape_ere "$APP/Contents/MacOS/Reddilert")"

[[ "$(uname -s)" == "Darwin" ]] || {
  echo "error: uninstall-macos.sh only runs on macOS." >&2
  exit 1
}

echo "Stopping LaunchAgent…"
launchctl bootout "gui/$UID_NUM" "$PLIST" >/dev/null 2>&1 || true
launchctl bootout "gui/$UID_NUM/$LABEL" >/dev/null 2>&1 || true
# Do not leave the label disabled for a future install.
launchctl enable "gui/$UID_NUM/$LABEL" >/dev/null 2>&1 || true

# bootout terminates the app, which stops its server child. Wait for it so the
# port is released before we report success.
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
if pgrep -f "$APP_PATTERN" >/dev/null 2>&1; then
  echo "warning: Reddilert.app is still running; it may need to be quit from the menu bar." >&2
fi

echo "Removing app and LaunchAgent…"
rm -rf "$APP"
rm -f "$PLIST"

echo
echo "Reddilert menu bar app uninstalled."
echo "  Removed: $APP"
echo "  Removed: $PLIST"
echo "  Kept:    $LOG_DIR (logs)"
