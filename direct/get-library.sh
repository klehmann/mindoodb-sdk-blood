#!/bin/sh
# Gets the library of MindooDB for this computer and puts it, checked by its SHA-256, into the folder of a program:
#   get-library.sh [DIRECTORY]        mindoodb-lib if there is none
# MINDOODB_LIBRARY_FROM is another place to get it from: an address, or a directory on this computer.
set -eu
VERSION=0.0.7
REPO=klehmann/mindoodb-sdk-blood
FROM=${MINDOODB_LIBRARY_FROM:-https://github.com/$REPO/releases/download/$VERSION}
# Written by scripts/release.sh.
SUMS='
macos-arm64 1512c25f34a8a8e9ace4ca60e3f6fc436a20427d5a7d16265aeee5493122e602
'
to=${1:-mindoodb-lib}
platform=$(uname -s)-$(uname -m)
case $platform in
Darwin-arm64) platform=macos-arm64 ;;
*) echo "There is no library for $platform yet" >&2; exit 1 ;;
esac
sum=$(echo "$SUMS" | awk -v p="$platform" '$1 == p { print $2 }')
[ -n "$sum" ] || { echo "There is no library for $platform in version $VERSION" >&2; exit 1; }
if [ "$(cat "$to/version" 2>/dev/null)" = "$sum" ]; then echo "$to has the library of version $VERSION already"; exit 0; fi

name=mindoodb-blood-$VERSION-$platform.tar.gz
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
case $FROM in
https://github.com/$REPO/*)
  # Some versions of curl call a missing file a success after --retry, so the file counts.
  curl -fsSL --retry 3 -o "$work/$name" "$FROM/$name" 2>/dev/null || true
  [ -s "$work/$name" ] ||
    { command -v gh >/dev/null && gh release download "$VERSION" --repo "$REPO" --pattern "$name" --dir "$work" --clobber; } ||
    { echo "$FROM/$name cannot be loaded" >&2; exit 1; } ;;
http://* | https://*) curl -fsSL --retry 3 -o "$work/$name" "$FROM/$name" ;;
*) cp "${FROM#file://}/$name" "$work/$name" ;;
esac
[ -s "$work/$name" ] || { echo "$FROM/$name cannot be loaded" >&2; exit 1; }
has=$(shasum -a 256 "$work/$name" | cut -d ' ' -f 1)
[ "$has" = "$sum" ] || { echo "$name is not what it should be: its SHA-256 is $has, not $sum" >&2; exit 1; }
mkdir -p "$to"
tar xzf "$work/$name" -C "$to"
echo "$sum" > "$to/version"
echo "$to has the library of version $VERSION for $platform"
