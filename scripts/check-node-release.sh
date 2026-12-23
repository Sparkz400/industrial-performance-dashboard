#!/bin/sh
# Trivy cannot see the copied Node.js binary, so compare the image with the newest Node.js 24 security release.
set -eu
installed=$(docker run --rm --entrypoint node "$1" --version)
required=$(curl -fsS https://nodejs.org/dist/index.json | jq -er '[.[] | select(.security and (.version | startswith("v24.")))][0].version')
echo "installed $installed, required $required"
test "$(printf '%s\n' "$required" "$installed" | sort -V | head -1)" = "$required"
