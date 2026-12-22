#!/usr/bin/env node
// Publica dist/ em https://morganapro.com.br/vouanotar/ (site "morganapro", projeto whatsweb-pro-2026).
// Parte da versão do morganapro que está no ar: mantém todos os arquivos dela, troca só os de
// /vouanotar/ e acrescenta as rotas da pasta. O app Morgana em si não muda.
//
// Uso: ./scripts/build.sh && node scripts/deploy-morganapro.mjs [--dry-run]
// Atenção: um "firebase deploy" feito pelo projeto do Morgana apaga /vouanotar/;
// depois dele, rode este script de novo.
import fs from 'fs';
import path from 'path';
import zlib from 'zlib';
import crypto from 'crypto';
import { execSync } from 'child_process';

const SITE = 'sites/morganapro';
const PREFIX = '/vouanotar';
const API = 'https://firebasehosting.googleapis.com/v1beta1';
const DIST = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..', 'dist');
const dryRun = process.argv.includes('--dry-run');

// Renova o token do firebase-tools antes de ler.
execSync('npx -y firebase-tools projects:list', { stdio: 'ignore' });
const token = JSON.parse(fs.readFileSync(`${process.env.HOME}/.config/configstore/firebase-tools.json`)).tokens.access_token;

async function call(method, url, body, extraHeaders = {}) {
    const res = await fetch(url.startsWith('http') ? url : `${API}/${url}`, {
        method,
        headers: { Authorization: `Bearer ${token}`, ...(body && !Buffer.isBuffer(body) ? { 'Content-Type': 'application/json' } : {}), ...extraHeaders },
        body: body ? (Buffer.isBuffer(body) ? body : JSON.stringify(body)) : undefined,
    });
    const text = await res.text();
    if (!res.ok) throw new Error(`${method} ${url} -> ${res.status}: ${text.slice(0, 500)}`);
    return text ? JSON.parse(text) : {};
}

function walk(dir) {
    return fs.readdirSync(dir, { withFileTypes: true }).flatMap(e =>
        e.isDirectory() ? walk(path.join(dir, e.name)) : [path.join(dir, e.name)]);
}

if (!fs.existsSync(path.join(DIST, 'index.html'))) throw new Error('dist/ vazio: rode ./scripts/build.sh antes.');

// 1. Versão no ar
const { releases } = await call('GET', `${SITE}/releases?pageSize=1`);
const live = releases[0].version;
console.log('No ar:', live.name, live.status);

// 2. Arquivos da versão no ar (sem os antigos de /vouanotar/)
const files = {};
let pageToken = '';
do {
    const r = await call('GET', `${live.name}/files?pageSize=1000${pageToken ? `&pageToken=${pageToken}` : ''}`);
    for (const f of r.files || []) if (!f.path.startsWith(PREFIX + '/')) files[f.path] = f.hash;
    pageToken = r.nextPageToken || '';
} while (pageToken);
const keptCount = Object.keys(files).length;

// 3. Arquivos do app
const blobs = {};
for (const abs of walk(DIST)) {
    const gz = zlib.gzipSync(fs.readFileSync(abs), { level: 9 });
    const hash = crypto.createHash('sha256').update(gz).digest('hex');
    files[`${PREFIX}/${path.relative(DIST, abs).split(path.sep).join('/')}`] = hash;
    blobs[hash] = gz;
}
console.log(`Morgana: ${keptCount} arquivos mantidos; Vou anotar: ${Object.keys(blobs).length} arquivos`);

// 4. Config: rotas da pasta antes da rota "**" do Morgana
const config = structuredClone(live.config || {});
config.rewrites = [{ glob: `${PREFIX}/**`, path: `${PREFIX}/index.html` },
    ...(config.rewrites || []).filter(r => !String(r.glob || '').startsWith(PREFIX))];
// Regex exata: glob "/vouanotar" também casa "/vouanotar/" e cria um loop.
config.redirects = [{ regex: `^${PREFIX}$`, location: `${PREFIX}/`, statusCode: 301 },
    ...(config.redirects || []).filter(r => !String(r.glob || r.regex || '').replace('^', '').startsWith(PREFIX))];
config.headers = [
    ...(config.headers || []).filter(h => !String(h.glob || '').startsWith(PREFIX)),
    { glob: `${PREFIX}/**`, headers: { 'Permissions-Policy': 'camera=(self), microphone=(self), geolocation=(), payment=()' } },
];

if (dryRun) {
    console.log(JSON.stringify({ rewrites: config.rewrites, redirects: config.redirects }, null, 2));
    console.log('--dry-run: nada publicado.');
    process.exit(0);
}

// 5. Nova versão, envio, finalização e publicação
const version = await call('POST', `${SITE}/versions`, { config, labels: { origem: 'vou-anotar' } });
const pop = await call('POST', `${version.name}:populateFiles`, { files });
for (const hash of pop.uploadRequiredHashes || []) {
    if (!blobs[hash]) throw new Error(`O servidor pediu um arquivo que não é do Vou anotar (${hash}); nada foi publicado.`);
    await call('POST', `${pop.uploadUrl}/${hash}`, blobs[hash], { 'Content-Type': 'application/octet-stream' });
}
await call('PATCH', `${version.name}?update_mask=status`, { status: 'FINALIZED' });
const rel = await call('POST', `${SITE}/releases?versionName=${version.name}`, { message: 'Vou anotar em /vouanotar' });
console.log('Publicado:', rel.name, '→ https://morganapro.com.br/vouanotar/');
console.log('Para voltar: Firebase Console > Hosting > morganapro > histórico de versões > ' + live.name.split('/').pop());
