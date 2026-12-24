#!/usr/bin/env bash
# Runs the version of Blood this package is written for, whatever the current
# folder is. It lives in a folder of its own and changes nothing else of yours.
#
#     tools/blood.sh install        downloads it and the package it needs, 400 MB unpacked
#     tools/blood.sh native OUT     builds the program
#     tools/blood.sh wasm OUT       builds the module for the browser
#     tools/blood.sh check          anything else goes to Blood as it is:
#     tools/blood.sh test           `test`, `lint`, `guide`, …
set -euo pipefail

version=0.0.21
archive=blood-$version-linux-x86_64.tar.gz
# From SHA256SUMS.txt of the release. Other systems have other archives there.
checksum=d04da5052614a835d88a8b8f8e6a49d1a0351bdb8d20b0428f71d397247ab53c
root=${OMARCS_BLOOD:-$HOME/.cache/omarcs-blood}
home=$root/home
package=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)

install() {
  local store=$home/.blood new
  mkdir -p "$root/dl" "$store/toolchains" "$store/bin"
  [ -f "$root/dl/$archive" ] ||
    curl -fL --proto '=https' -o "$root/dl/$archive" "https://github.com/anomalyco/blood/releases/download/v$version/$archive"
  echo "$checksum  $root/dl/$archive" | sha256sum --check --quiet
  new=$(mktemp -d "$store/toolchains/new.XXXXXX")
  tar -xzf "$root/dl/$archive" -C "$new" --no-same-owner
  chmod 755 "$new"
  mv -T "$new" "$store/toolchains/v$version"
  ln -sfn "toolchains/v$version" "$store/default"
  ln -sfn ../default/blood "$store/bin/blood"
  ln -sfn ../default/blood-dev "$store/bin/blood-dev"
  run --version
  (cd "$package" && run pkg fetch)
}

# Blood keeps its own files in the home folder, so it gets another one.
run() { HOME=$home BLOOD_CALLS=off BLOOD_PKG_CACHE=$root/pkgs "$home/.blood/bin/blood" "$@"; }

[ $# -gt 0 ] || { sed -n '2,/^set /p' "$0" | sed '$d; s/^# \{0,1\}//'; exit 2; }
if [ "$1" = install ]; then install; exit; fi
[ -x "$home/.blood/bin/blood" ] || { echo "Blood is missing: $0 install" >&2; exit 1; }
case $1 in
  native | wasm)
    out=$(realpath -m "${2:?where to}")
    cd "$package"
    if [ "$1" = native ]; then run build omarcs.main -o "$out"
    else run build omarcs.browser --target wasm32-unknown-unknown --emit cdylib -o "$out"; fi
    ;;
  *) cd "$package" && run "$@" ;;
esac
