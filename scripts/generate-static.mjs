#!/usr/bin/env node
// scripts/generate-static.mjs
// Auto-discovers ALL brands and ALL phone slugs from the live API,
// then snapshots every single one into ./fast-api/
//
// Usage:
//   node scripts/generate-static.mjs
//   BASE_URL=https://gsm-api.oliwebd.workers.dev node scripts/generate-static.mjs
//
// Options (env vars):
//   BRAND_PAGES=3        — how many pages to fetch per brand (default: 1)
//   CONCURRENCY=5        — parallel requests (default: 5)
//   SKIP_PHONES=true     — skip individual phone detail pages

import { writeFileSync, readFileSync, mkdirSync, existsSync } from 'fs';
import { join, dirname } from 'path';
import { fileURLToPath } from 'url';

const __dir = dirname(fileURLToPath(import.meta.url));
const OUT_DIR = join(__dir, '..', 'public', 'fast', 'api');
const BASE = process.env.BASE_URL || 'http://localhost:8787';
const ADMIN_KEY = process.env.ADMIN_KEY || 'oliwebd9900882121';
const BRAND_PAGES = parseInt(process.env.BRAND_PAGES || '1', 10);
const CONCURRENCY = parseInt(process.env.CONCURRENCY || '5', 10);
const SKIP_PHONES = process.env.SKIP_PHONES === 'true';

// ── Helpers ──────────────────────────────────────────────────────────────────
function ensureDir(p) {
  const d = dirname(p);
  if (!existsSync(d)) mkdirSync(d, { recursive: true });
}

async function fetchJSON(route) {
  const url = new URL(`${BASE}${route}`);
  url.searchParams.set('key', ADMIN_KEY);
  const res = await fetch(url.toString());
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}

function save(file, data) {
  const outPath = join(OUT_DIR, file);
  ensureDir(outPath);
  writeFileSync(outPath, JSON.stringify(data, null, 2), 'utf8');
}

async function pool(tasks, concurrency) {
  let i = 0, ok = 0, fail = 0;
  async function next() {
    while (i < tasks.length) {
      const task = tasks[i++];
      try { await task(); ok++; }
      catch { fail++; }
    }
  }
  await Promise.all(Array.from({ length: concurrency }, next));
  return { ok, fail };
}

// ── Main ─────────────────────────────────────────────────────────────────────
console.log(`\n⚡ GSM-API → Full Static Snapshot Generator`);
console.log(`   Source      : ${BASE}`);
console.log(`   Output      : ./fast-api/`);
console.log(`   Brand pages : ${BRAND_PAGES}`);
console.log(`   Concurrency : ${CONCURRENCY}`);
console.log(`   Skip phones : ${SKIP_PHONES}\n`);

let totalOk = 0, totalFail = 0;

// ── Step 1: Core endpoints ────────────────────────────────────────────────────
console.log('── Step 1: Core endpoints');
const CORE = [
  ['/api/phones', 'phones.json'],
  ['/api/latest', 'latest.json'],
  ['/api/instores', 'instores.json'],
  ['/api/rumored', 'rumored.json'],
  ['/api/cache/stats', 'cache-stats.json'],
];
for (const [route, file] of CORE) {
  process.stdout.write(`  ${route} ... `);
  try {
    save(file, await fetchJSON(route));
    console.log('✅');
    totalOk++;
  } catch (e) {
    console.log(`⚠️  (${e.message})`);
    totalFail++;
  }
}

// ── Step 2: All brands ────────────────────────────────────────────────────────
console.log('\n── Step 2: All brands');
let brands = [];
try {
  const d = await fetchJSON('/api/phones');
  brands = d?.data ?? [];
  console.log(`  Found ${brands.length} brands\n`);
} catch (e) {
  console.log(`  ⚠️  Could not load brands: ${e.message}\n`);
}

const brandResult = await pool(brands.map(brand => async () => {
  const route = `/api/brands/${brand.link}?pages=${BRAND_PAGES}`;
  process.stdout.write(`  ${brand.link} ... `);
  save(`brands/${brand.link}.json`, await fetchJSON(route));
  console.log('✅');
}), CONCURRENCY);
totalOk += brandResult.ok;
totalFail += brandResult.fail;

// ── Step 3: All individual phones ─────────────────────────────────────────────
if (!SKIP_PHONES) {
  console.log('\n── Step 3: All individual phones');

  const allSlugs = new Set();
  for (const brand of brands) {
    try {
      const raw = JSON.parse(readFileSync(join(OUT_DIR, `brands/${brand.link}.json`), 'utf8'));
      for (const p of raw?.data?.phones ?? []) {
        if (p.link) allSlugs.add(p.link);
      }
    } catch { /* brand snapshot missing, skip */ }
  }
  console.log(`  Found ${allSlugs.size} unique phone slugs\n`);

  const phoneResult = await pool([...allSlugs].map(slug => async () => {
    process.stdout.write(`  ${slug} ... `);
    save(`phones/${slug}.json`, await fetchJSON(`/api/phones/${slug}`));
    console.log('✅');
  }), CONCURRENCY);
  totalOk += phoneResult.ok;
  totalFail += phoneResult.fail;
} else {
  console.log('\n── Step 3: Skipped (SKIP_PHONES=true)');
}

// ── Done ─────────────────────────────────────────────────────────────────────
console.log(`\n✔  ${totalOk} snapshots written, ${totalFail} skipped.`);
console.log(`\nNext:  pnpm run deploy\n`);
