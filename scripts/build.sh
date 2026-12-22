#!/usr/bin/env bash
# Monta dist/ só com os arquivos públicos do app (sem docs, README, configs), minificados.
set -euo pipefail
cd "$(dirname "$0")/.."
BIN=node_modules/.bin
[ -x "$BIN/terser" ] || npm install --no-audit --no-fund >/dev/null

rm -rf dist && mkdir -p dist/js dist/css
cp download.html dist/
cp -r favicon.png icon.png icon-192.png icon-512.png pix-qr.png manifest.json assets dist/

# JS: sem renomear nomes globais (o HTML chama funções por onclick).
"$BIN/terser" js/app.js --compress passes=2 --mangle --ecma 2020 -o dist/js/app.js
"$BIN/terser" js/features.js --compress passes=2 --mangle --ecma 2020 -o dist/js/features.js
"$BIN/terser" js/extras.js --compress passes=2 --mangle --ecma 2020 -o dist/js/extras.js
"$BIN/terser" js/native.js --compress passes=2 --mangle --ecma 2020 -o dist/js/native.js
ASSET_V=$(grep -o 'js/app.js?v=[0-9A-Za-z_]*' index.html | head -1 | cut -d= -f2)
[ -n "$ASSET_V" ] || { echo "versão ?v= não encontrada no index.html" >&2; exit 1; }
sed "s/__ASSET_V__/$ASSET_V/g" sw.js | "$BIN/terser" --compress --mangle --ecma 2020 -o dist/sw.js
"$BIN/lightningcss" --minify css/styles.css -o dist/css/styles.css
"$BIN/lightningcss" --minify css/features.css -o dist/css/features.css
"$BIN/lightningcss" --minify css/desktop.css -o dist/css/desktop.css
"$BIN/lightningcss" --minify css/mobile.css -o dist/css/mobile.css
"$BIN/html-minifier-terser" --collapse-whitespace --conservative-collapse --remove-comments \
    --minify-css true --minify-js '{"mangle":false,"compress":false}' -o dist/index.html index.html

node -e '
const fs=require("fs"),zlib=require("zlib");
for (const f of ["index.html","js/app.js","css/styles.css","sw.js"]) {
  const a=fs.readFileSync(f), b=fs.readFileSync("dist/"+f);
  const gz=x=>zlib.gzipSync(x,{level:9}).length;
  console.log(f.padEnd(15), (a.length/1024).toFixed(0).padStart(5)+"KB ->", (b.length/1024).toFixed(0).padStart(4)+"KB", "| gzip", (gz(a)/1024).toFixed(0)+"KB ->", (gz(b)/1024).toFixed(0)+"KB");
}'
echo "dist/ pronto: $(find dist -type f | wc -l) arquivos"
