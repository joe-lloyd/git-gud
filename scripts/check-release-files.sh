#!/usr/bin/env bash
# Fails unless every file people and the updaters need is on a release.
# The Android app is not on the list, because a release may go out without it.
#
# Usage: gh release view v1.2.3 --json assets -q '.assets[].name' | scripts/check-release-files.sh 1.2.3

set -euo pipefail

version="$1"
have="$(cat)"
missing=""

for file in \
  "Git-Gud-$version-arm64.dmg" "Git-Gud-$version.dmg" \
  "Git-Gud-$version-arm64-mac.zip" "Git-Gud-$version-mac.zip" latest-mac.yml \
  "Git-Gud-Setup-$version.exe" "Git-Gud-Setup-$version.exe.blockmap" latest.yml \
  "Git-Gud-$version.AppImage" latest-linux.yml \
  "gitgud-headless-$version.js" "gitgud-headless-$version.js.sha256" \
  "gitgud-relay-$version.js" "gitgud-relay-$version.js.sha256"; do
  grep -qxF -- "$file" <<<"$have" || missing="$missing $file"
done

if [[ -n "$missing" ]]; then
  echo "::error::The release stays a draft, because these files are missing:$missing" >&2
  exit 1
fi
