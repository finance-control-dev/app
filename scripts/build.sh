#!/usr/bin/env bash
# Monta dist/ só com os arquivos públicos do app (sem docs, README, configs).
set -euo pipefail
cd "$(dirname "$0")/.."
rm -rf dist && mkdir -p dist
cp -r index.html manifest.json sw.js favicon.png icon.png icon-192.png icon-512.png pix-qr.png assets css js dist/
echo "dist/ pronto: $(find dist -type f | wc -l) arquivos"
