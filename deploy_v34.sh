#!/usr/bin/env bash
# Run as the account owning the checkout. Only activate while the service is stopped.
set -euo pipefail
cd "$(dirname "$0")"
umask 077
case "${1:-}" in
  prepare)
    work=$(mktemp -d bin/v34.XXXXXXXX)
    python3 -m zipfile -e bin/v34-private.zip "$work/src"
    python3 build_release.py --sources "$work/src" --out "$work/native" --jobs 1
    HEX_BIN_DIR="$work/native" node tests/roster.mjs
    git rev-parse HEAD > "$work/revision"
    printf '%s\n' "$work" > bin/v34-prepared
    echo "Ready: $work"
    ;;
  activate)
    [[ $# == 1 || ( $# == 2 && "$2" == "--reset-bot-elo" ) ]] || exit 2
    work=$(cat bin/v34-prepared)
    [[ "$work" =~ ^bin/v34\.[a-zA-Z0-9]{8}$ ]]
    [[ "$(cat "$work/revision")" == "$(git rev-parse HEAD)" ]]
    if systemctl is-active --quiet hexarena; then
      echo "Stop hexarena before activation." >&2
      exit 1
    fi
    mkdir "$work/previous"
    for item in server_engine bots native_manifest.json; do
      if [[ -e bin/$item ]]; then
        cp -a "bin/$item" "$work/previous/"
      fi
    done
    cp -a "$work/native/." bin/
    if [[ "${2:-}" == "--reset-bot-elo" ]]; then
      node server/reset_v34.mjs --apply
    fi
    echo "Previous binaries: $work/previous"
    ;;
  *)
    echo "Usage: bash deploy_v34.sh prepare|activate [--reset-bot-elo]" >&2
    exit 2
    ;;
esac
