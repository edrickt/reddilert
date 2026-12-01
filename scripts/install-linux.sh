#!/usr/bin/env bash
# Install Reddilert as a systemd user service.
#
# Linux has no tray icon, so the service is controlled with systemctl and the
# logs are read with journalctl. No root is required.
set -euo pipefail

readonly SERVICE_NAME='reddilert.service'
readonly UNIT_TEMPLATE_NAME='reddilert.service.in'

# Set while a generated unit file is being staged; the EXIT trap removes it.
tmp_unit=''

die() {
  printf 'error: %s\n' "$*" >&2
  exit 1
}

warn() {
  printf 'warning: %s\n' "$*" >&2
}

info() {
  printf '%s\n' "$*"
}

usage() {
  cat <<'EOF'
Usage: bash scripts/install-linux.sh [--linger] [--print-unit]

Install Reddilert as a systemd user service for the current user. The service
starts at login and restarts if the server crashes. No root is required.

Options:
  --linger      Also enable lingering (loginctl enable-linger) so the service
                keeps running when you are not logged in. This keeps all of
                your user's processes alive after logout; disable it later
                with: loginctl disable-linger "$USER"
  --print-unit  Print the systemd unit that would be installed and exit.
                Diagnostic only: nothing is written, enabled or started.
  -h, --help    Show this help.

Linux has no tray icon. Use systemctl and journalctl:
  systemctl --user status reddilert.service
  journalctl --user -u reddilert.service -f
EOF
}

# Render a value that systemd uses whole, such as WorkingDirectory=. systemd
# does NOT unquote path settings: config_parse_working_directory() passes the
# value straight to path_simplify_and_warn(), so surrounding quotes become part
# of the path and the unit fails to load as "not absolute". The value runs to
# the end of the line and is trimmed, so inner spaces are safe while a leading
# or trailing space is not. Double % so specifier expansion leaves it literal.
systemd_path_value() {
  local value=$1
  case $value in
    *$'\n'* | *$'\r'*)
      die "cannot represent a path containing a newline: $value"
      ;;
  esac
  case $value in
    [[:space:]]* | *[[:space:]])
      die "cannot represent a path starting or ending with whitespace: $value"
      ;;
  esac
  value=${value//%/%%}
  printf '%s' "$value"
}

# Escape one ExecStart= argument: quote it for systemd's command line parser,
# then escape specifiers (%%) and variable expansion ($$); the $$ replacement
# must itself be escaped or bash substitutes its own PID. Escaping the
# backslash and double quote keeps the argument intact as a single token.
systemd_exec_arg() {
  local value=$1
  case $value in
    *$'\n'* | *$'\r'*)
      die "cannot represent an argument containing a newline: $value"
      ;;
  esac
  value=${value//\\/\\\\}
  value=${value//\"/\\\"}
  value=${value//\$/\$\$}
  value=${value//%/%%}
  printf '"%s"' "$value"
}

# Literal, glob- and replacement-safe substitution. Used instead of sed or
# ${var//pat/repl} so repository paths containing & or $ are never rewritten.
replace_literal() {
  local haystack=$1 needle=$2 replacement=$3 out='' rest=$1
  while [[ $rest == *"$needle"* ]]; do
    out+=${rest%%"$needle"*}
    out+=$replacement
    rest=${rest#*"$needle"}
  done
  printf '%s' "$out$rest"
}

render_unit() {
  local template=$1 working_directory=$2 exec_start=$3 content
  [[ -f $template ]] || die "unit template not found: $template"
  content=$(cat "$template") || die "cannot read unit template: $template"
  content=$(replace_literal "$content" '@WORKING_DIRECTORY@' "$working_directory")
  content=$(replace_literal "$content" '@EXEC_START@' "$exec_start")
  printf '%s\n' "$content"
}

resolve_node() {
  local node_path
  node_path=$(command -v node 2>/dev/null) || node_path=''
  [[ -n $node_path ]] ||
    die 'node was not found on PATH. Install Node.js 24 or newer and try again.'
  # Stores an absolute path in the unit so systemd does not depend on the
  # login shell's PATH. Resolve symlinks (nvm, asdf, volta) when possible.
  if readlink -f "$node_path" >/dev/null 2>&1; then
    node_path=$(readlink -f "$node_path")
  else
    node_path="$(cd "$(dirname "$node_path")" && pwd -P)/$(basename "$node_path")"
  fi
  printf '%s' "$node_path"
}

check_user_systemd() {
  command -v systemctl >/dev/null 2>&1 ||
    die 'systemctl was not found. This installer requires systemd.'
  if ! systemctl --user show-environment >/dev/null 2>&1; then
    die 'systemctl --user is not available for this session.
Log in on a local or SSH session so a systemd user manager exists, make sure
XDG_RUNTIME_DIR is set, or enable lingering from a working session with:
  loginctl enable-linger "$USER"
Then run this installer again.'
  fi
}

main() {
  local linger=0 print_unit=0 unit_dir unit_path

  tmp_unit=''
  trap 'if [[ -n ${tmp_unit:-} ]]; then rm -f "$tmp_unit"; fi' EXIT

  while (($# > 0)); do
    case $1 in
      --linger) linger=1 ;;
      --print-unit) print_unit=1 ;;
      -h | --help)
        usage
        exit 0
        ;;
      *)
        die "unknown argument: $1 (try --help)"
        ;;
    esac
    shift
  done

  local script_dir repo_root
  script_dir=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd -P)
  repo_root=$(cd "$script_dir/.." && pwd -P)

  [[ -f "$repo_root/src/server.js" ]] ||
    die "src/server.js was not found under $repo_root; this script must stay inside the Reddilert repository."
  [[ -n ${HOME:-} ]] || die 'HOME is not set.'

  local node_bin node_version
  node_bin=$(resolve_node)
  node_version=$("$node_bin" -v)
  if ! "$node_bin" -e 'process.exit(Number(process.versions.node.split(".")[0]) >= 24 ? 0 : 1)'; then
    die "Node $node_version is too old. Reddilert requires Node.js 24 or newer (found $node_bin)."
  fi

  [[ -f "$repo_root/node_modules/nodemailer/package.json" ]] ||
    die "dependencies are not installed: $repo_root/node_modules/nodemailer is missing.
Run this first:
  cd \"$repo_root\" && npm install"

  unit_dir="$HOME/.config/systemd/user"
  unit_path="$unit_dir/reddilert.service"

  local exec_start unit_content working_directory
  # Resolve the working directory before the argument list: inside `$( )` a die
  # would only exit the inner subshell and leave an empty WorkingDirectory, so
  # the server would start in $HOME with a fresh database.
  working_directory=$(systemd_path_value "$repo_root")
  exec_start="$(systemd_exec_arg "$node_bin") $(systemd_exec_arg '--env-file-if-exists=.env') $(systemd_exec_arg 'src/server.js')"
  unit_content=$(render_unit \
    "$script_dir/linux/$UNIT_TEMPLATE_NAME" \
    "$working_directory" \
    "$exec_start")

  # Diagnostic path used to inspect the escaping without touching systemd.
  if ((print_unit)); then
    printf 'unit path: %s\n' "$unit_path" >&2
    printf '%s\n' "$unit_content"
    exit 0
  fi

  [[ $(uname -s) == Linux ]] ||
    die "this installer only supports Linux (detected $(uname -s)). Use install-macos.sh on macOS or install-windows.ps1 on Windows."

  check_user_systemd

  mkdir -p "$unit_dir"

  local unit_changed=1
  tmp_unit=$(mktemp "$unit_dir/.reddilert.service.XXXXXX")
  printf '%s\n' "$unit_content" >"$tmp_unit"
  if [[ -f $unit_path ]] && cmp -s "$tmp_unit" "$unit_path"; then
    unit_changed=0
    rm -f "$tmp_unit"
    tmp_unit=''
    info "Unit already up to date: $unit_path"
  else
    chmod 644 "$tmp_unit"
    mv -f "$tmp_unit" "$unit_path"
    tmp_unit=''
    info "Installed unit: $unit_path"
  fi

  systemctl --user daemon-reload || die 'systemctl --user daemon-reload failed'

  local was_active=0
  if systemctl --user is-active --quiet "$SERVICE_NAME"; then
    was_active=1
  fi

  # A service stuck in a crash loop refuses to start again without this.
  systemctl --user reset-failed "$SERVICE_NAME" >/dev/null 2>&1 || true

  if ! systemctl --user enable --now "$SERVICE_NAME"; then
    systemctl --user --no-pager status "$SERVICE_NAME" || true
    die "could not enable and start $SERVICE_NAME"
  fi

  # enable --now leaves an already running service on the old unit, so pick up
  # unit changes (for example a new node path) immediately.
  if ((unit_changed && was_active)); then
    info 'Unit changed while the service was running; restarting it.'
    systemctl --user restart "$SERVICE_NAME"
  fi

  if ((linger)); then
    local current_user=${USER:-$(id -un)}
    if ! command -v loginctl >/dev/null 2>&1; then
      warn 'loginctl was not found; lingering was not enabled.'
    elif loginctl enable-linger "$current_user"; then
      info "Enabled lingering for $current_user: the service keeps running after logout."
      info "Tradeoff: lingering also keeps your other user processes alive while logged out."
      info "Disable it later with: loginctl disable-linger \"$current_user\""
    else
      warn "could not enable lingering for $current_user (polkit may require authentication)."
      warn "Run: sudo loginctl enable-linger \"$current_user\""
    fi
  fi

  info ''
  info 'Reddilert is installed as a systemd user service.'
  info "  Unit:   $unit_path"
  info "  Repo:   $repo_root"
  info "  Node:   $node_bin ($node_version)"
  info '  UI:     http://localhost:3000 (default; saved settings may use another port)'
  info "  Status: systemctl --user status $SERVICE_NAME"
  info "  Logs:   journalctl --user -u $SERVICE_NAME -f"
  info "  Stop:   systemctl --user stop $SERVICE_NAME"
  info "  Remove: bash \"$script_dir/uninstall-linux.sh\""
  info ''
  info 'Linux has no tray icon: control the server with systemctl.'
  info ''

  systemctl --user --no-pager status "$SERVICE_NAME" || true
}

main "$@"
