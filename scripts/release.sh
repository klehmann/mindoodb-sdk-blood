#!/bin/sh
# Builds the library and packs it for each platform into out/release, with the licences of what is in it, and writes the checksums into
# direct/get-library.sh. It uploads nothing. It needs the source of MindooDB's core in .core/, see AGENTS.md.
#   scripts/release.sh [--packed]     --packed does not build again
set -eu
cd "$(dirname "$0")/.."
version=$(sed -n 's/^VERSION=//p' direct/get-library.sh)
for f in direct/package.blood mindoodb/package.blood package.json; do
  grep -q "version\"*: \"$version\"" "$f" || { echo "$f has another version than get-library.sh" >&2; exit 1; }
done
rm -rf out/release; mkdir -p out/release
sums=
# RUST_TARGET BLOOD_TARGET LD_PLATFORM MIN_VERSION
while read -r rust platform ld min; do
  [ "${1:-}" = --packed ] || (cd mdb-c && cargo build --release --lib --target "$rust")
  at=out/library/$platform
  rm -rf "$at"; mkdir -p "$at"
  scripts/pack.sh "$rust" "$ld" "$min" "$at/libmdb_c.a"
  cp LICENSE "$at/"
  python3 scripts/notices.py "$rust" > "$at/THIRD-PARTY.txt"
  name=mindoodb-blood-$version-$platform.tar.gz
  COPYFILE_DISABLE=1 tar --uid 0 --gid 0 --uname "" --gname "" -czf "out/release/$name" -C "$at" LICENSE THIRD-PARTY.txt libmdb_c.a
  sums="$sums$platform $(shasum -a 256 "out/release/$name" | cut -d ' ' -f 1)
"
done <<TARGETS
aarch64-apple-darwin macos-arm64 macos 15.0
TARGETS
SUMS=$sums python3 - <<'PY'
import os, re
path = 'direct/get-library.sh'
text = open(path).read()
new = re.sub(r"SUMS='\n[^']*'", lambda _: "SUMS='\n" + os.environ['SUMS'] + "'", text, count=1)
open(path, 'w').write(new)
PY
ls -l out/release
for to in tests examples/cli; do MINDOODB_LIBRARY_FROM=$PWD/out/release sh direct/get-library.sh "$to/mindoodb-lib"; done
