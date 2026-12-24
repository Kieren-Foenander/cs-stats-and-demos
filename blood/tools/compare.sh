#!/usr/bin/env bash
# Compares the facts of the Rust parser with those of the Blood one, value by
# value, natively and as WASM. One line for each Demo; fails if any differs.
#
#     tools/compare.sh FACTS_COMPARE PROGRAM MODULE DEMO...
#
# FACTS_COMPARE comes from blood-compare, the others from tools/blood.sh. JOBS
# says how many Demos go at once, 4 if nothing else is asked for. The facts go to
# a temporary folder below TMPDIR and need about as much room as the Demos.
set -euo pipefail
[ $# -ge 4 ] || { sed -n '2,/^set /p' "$0" | sed '$d; s/^# \{0,1\}//'; exit 2; }
export compare program module reader
compare=$(realpath "$1") program=$(realpath "$2") module=$(realpath "$3")
reader=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/wasm.mjs
shift 3

one() {
  local demo=$1 facts native wasm fine=0
  facts=$(mktemp -d "${TMPDIR:-/tmp}/facts.XXXXXX")
  if RAYON_NUM_THREADS=4 "$compare" dump "$demo" "$facts/rust" > /dev/null 2> "$facts/said"; then
    if BLOOD_THREADS=4 "$program" facts "$demo" "$facts/blood" > /dev/null 2> "$facts/said"; then
      native=$("$compare" check "$facts/rust" "$facts/blood" | tail -1)
      # Whatever Rust makes of them has to be the same as well.
      "$compare" load "$facts/blood" > "$facts/said" || native="LOADED BADLY: $(tail -1 "$facts/said")"
    else native="FAILED: $(tail -1 "$facts/said")"; fi
    wasm=$(node --no-warnings "$reader" "$module" "$demo" "$facts/rust" 2>&1 | tail -1) || true
    [[ $native == same:* && $wasm == same* ]] && fine=1
  else
    # What Rust refuses, the others have to refuse as well.
    fine=1
    if "$program" facts "$demo" > /dev/null 2> "$facts/said"; then fine=0; fi
    native="refused by Rust and here: $(tail -1 "$facts/said")"
    if node --no-warnings "$reader" "$module" "$demo" > "$facts/said" 2>&1; then fine=0; fi
    wasm=$(grep '^Error' "$facts/said" | head -1)
  fi
  [ $fine = 1 ] && echo -n "same       " || echo -n "DIFFERENT  "
  echo "$(basename "$demo" .dem) | $native | wasm: $wasm"
  rm -rf "$facts"
  [ $fine = 1 ]
}
export -f one
printf '%s\0' "$@" | xargs -0 -P "${JOBS:-4}" -I{} bash -c 'one "$1"' _ {}
