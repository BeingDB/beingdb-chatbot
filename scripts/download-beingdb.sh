#!/usr/bin/env bash
# GitHub Actions: download the BeingDB release that the installed beingdb-wasm was
# built from, check its checksum, and set BEINGDB for later steps.
set -euo pipefail

version=$(jq -er .beingdb.version "$(dirname "$0")/../node_modules/beingdb-wasm/prebuilt/runtime.json")
name="beingdb-$version-linux-x86_64"
base="https://github.com/beingdb/beingdb/releases/download/v$version"

cd "$RUNNER_TEMP"
# GitHub's download servers occasionally return transient errors.
for file in "$name.tar.gz" SHA256SUMS; do
  curl -fsSL --retry 5 --retry-all-errors --retry-delay 3 -o "$file" "$base/$file"
done
grep " $name.tar.gz\$" SHA256SUMS | sha256sum -c -
tar -xzf "$name.tar.gz"
echo "BEINGDB=$RUNNER_TEMP/$name/beingdb" >> "$GITHUB_ENV"
