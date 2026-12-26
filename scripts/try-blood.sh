#!/bin/sh
# Does all of this work with another version of Blood? On a copy, nothing here changes.
#   scripts/try-blood.sh VERSION       it has to be there: blood toolchain install VERSION
set -eu
cd "$(dirname "$0")/.."
version=$1
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
git ls-files -co --exclude-standard | grep -v '^examples/app/' | while read -r f; do
  [ -f "$f" ] && mkdir -p "$work/$(dirname "$f")" && cp "$f" "$work/$f"
done
for at in tests examples/cli; do cp -R "$at/mindoodb-lib" "$work/$at/"; done
cd "$work"
sed -i.old "s/toolchain: \"[^\"]*\"/toolchain: \"$version\"/" workspace.blood
failed=
try() { echo "== $*"; "$@" > log 2>&1 || { failed="$failed
  $*"; tail -30 log; }; }
blood --version
try blood check
try blood lint
try blood test
try blood build shop.main --release -o shop
export SHOP_PASSWORD=only-for-trying
try ./shop data new Anna
try ./shop data add Milk
try sh -c './shop data | grep -q Milk'
[ -z "$failed" ] && echo "Works with Blood $version" || { echo "Failed with Blood $version:$failed"; exit 1; }
