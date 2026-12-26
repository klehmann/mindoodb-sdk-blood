#!/bin/sh
# Folds a library into one object that only shows the functions of mdb-c.
#   pack.sh RUST_TARGET LD_PLATFORM MIN_VERSION OUT.a, as in: pack.sh aarch64-apple-darwin macos 15.0 libmdb_c.a
set -e
cd "$(dirname "$0")/.."
work=$(mktemp -d); trap 'rm -rf "$work"' EXIT
for f in call take start next abi; do echo "_mdb_$f"; done > "$work/exports"
ld -r -arch arm64 -platform_version "$2" "$3" "$3" -exported_symbols_list "$work/exports" \
  $(sed 's/^/-u /' "$work/exports") "mdb-c/target/$1/release/libmdb_c.a" -o "$work/mdb.o" 2> "$work/log" || { cat "$work/log"; exit 1; }
strip -S -x "$work/mdb.o"
# Error messages name source files, and so the home directory of whoever built it.
python3 .core/sdks/no_paths.py "$work/mdb.o"
rm -f "$4"
ar rcs "$4" "$work/mdb.o"
