#!/usr/bin/env bash
# Shared by CI and local releases; validate the exact archive before signing.
set -euo pipefail

if [[ $# -ne 2 ]]; then
  echo "Usage: $0 <Sevqo.app> <archive.tar.gz>" >&2
  exit 2
fi
app="$1"
archive="$2"
script_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

COPYFILE_DISABLE=1 tar --exclude='._*' --exclude='*/._*' -czf "$archive" \
  -C "$(dirname "$app")" "$(basename "$app")"
python3 "$script_dir/validate_updater_archive.py" "$archive"
