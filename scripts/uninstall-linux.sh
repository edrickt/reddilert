#!/usr/bin/env bash
# Remove the Reddilert systemd user service installed by install-linux.sh.
#
# Safe to run more than once. data/ and the journal logs are kept. Lingering,
# if it was enabled, is intentionally left alone.
set -euo pipefail

readonly SERVICE_NAME='reddilert.service'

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
Usage: bash scripts/uninstall-linux.sh

Stop and remove the Reddilert systemd user service. Safe to run repeatedly.

Kept on purpose:
  - the repository's data/ directory (settings, database)
  - journal logs (still readable with journalctl)
  - lingering, if you enabled it with --linger
EOF
}

resolve_repo_root() {
  local script_dir
  script_dir=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd -P)
  cd "$script_dir/.." && pwd -P
}

main() {
  while (($# > 0)); do
    case $1 in
      -h | --help)
        usage
        exit 0
        ;;
      *)
        die "unknown argument: $1 (try --help)"
        ;;
    esac
  done

  [[ -n ${HOME:-} ]] || die 'HOME is not set.'

  local repo_root unit_path
  repo_root=$(resolve_repo_root)
  unit_path="$HOME/.config/systemd/user/reddilert.service"

  local have_user_systemd=0
  if command -v systemctl >/dev/null 2>&1 &&
    systemctl --user show-environment >/dev/null 2>&1; then
    have_user_systemd=1
  elif [[ $(uname -s) == Linux ]]; then
    warn 'systemctl --user is not available; removing the unit file without stopping a service.'
    warn 'Make sure no reddilert server is still running.'
  fi

  if ((have_user_systemd)); then
    local was_active=0
    if systemctl --user is-active --quiet "$SERVICE_NAME"; then
      was_active=1
    fi
    if ! systemctl --user disable --now "$SERVICE_NAME" >/dev/null 2>&1; then
      if ((was_active)); then
        warn "could not disable and stop $SERVICE_NAME; check: systemctl --user status $SERVICE_NAME"
      fi
    elif ((was_active)); then
      info "Stopped $SERVICE_NAME."
    fi
  fi

  if [[ -f $unit_path ]]; then
    rm -f "$unit_path"
    info "Removed unit: $unit_path"
  else
    info "Unit was not installed: $unit_path"
  fi

  # When no user manager is running, systemctl disable cannot remove the
  # default.target.wants symlink, so clear it here instead.
  local wants_link="$HOME/.config/systemd/user/default.target.wants/reddilert.service"
  if [[ -L $wants_link ]]; then
    rm -f "$wants_link"
    rmdir "$HOME/.config/systemd/user/default.target.wants" 2>/dev/null || true
    info "Removed enable link: $wants_link"
  fi

  if ((have_user_systemd)); then
    systemctl --user daemon-reload || warn 'systemctl --user daemon-reload failed'
    # Clears a failed/crash-loop state so a later reinstall starts cleanly.
    systemctl --user reset-failed "$SERVICE_NAME" >/dev/null 2>&1 || true
  fi

  info ''
  info 'Reddilert systemd user service is uninstalled.'
  info "  Repository: $repo_root (data/ and logs were left untouched)"
  info '  Lingering:  left unchanged (disable with: loginctl disable-linger "$USER")'
  info "  Journal:    journalctl --user -u $SERVICE_NAME still shows past logs"
}

main "$@"
