#!/usr/bin/env node
// scripts/gen-fastapi.mjs
// Auto-discovers ALL brands and ALL phone slugs from the live API,
// then snapshots every single one into ./public/fast/api/
// Images: checks if WebP exists locally, if not downloads & converts via sharp.
//
// Usage:
//   node scripts/gen-fastapi.mjs
//   BASE_URL=https://gsm-api.oliwebd.workers.dev node scripts/gen-fastapi.mjs
//
// Options (env vars):
//   BRAND_PAGES=2        — how many pages to fetch per brand (default: 2)
//   CONCURRENCY=100      — parallel requests (default: 100)
//   SKIP_PHONES=true     — skip individual phone detail pages
//   SKIP_IMAGES=true     — skip image downloading & conversion

import { writeFileSync, readFileSync, mkdirSync, existsSync } from 'fs';
import { join, dirname } from 'path';
import { fileURLToPath } from 'url';
import sharp from 'sharp';

const __dir      = dirname(fileURLToPath(import.meta.url));
const OUT_DIR    = join(__dir, '..', 'public', 'fast', 'api');
const IMAGES_DIR = join(__dir, '..', 'public', 'imagesDL');

const BASE        = process.env.BASE_URL    || 'https://gsm-api.oliwebd.workers.dev';
const ADMIN_KEY   = process.env.ADMIN_KEY   || 'oliwebd9900882121';
const BRAND_PAGES = parseInt(process.env.BRAND_PAGES  || '2',   10);
const CONCURRENCY = parseInt(process.env.CONCURRENCY  || '100', 10);
const SKIP_PHONES = process.env.SKIP_PHONES === 'true';
const SKIP_IMAGES = process.env.SKIP_IMAGES === 'true';

// ── ANSI colours ──────────────────────────────────────────────────────────────
const C = {
  reset:  '\x1b[0m',
  bold:   '\x1b[1m',
  dim:    '\x1b[2m',
  green:  '\x1b[32m',
  yellow: '\x1b[33m',
  cyan:   '\x1b[36m',
  blue:   '\x1b[34m',
  magenta:'\x1b[35m',
  red:    '\x1b[31m',
  white:  '\x1b[97m',
  gray:   '\x1b[90m',
};

const fmt = {
  num:    v  => `${C.bold}${C.white}${fmtK(v)}${C.reset}`,
  ok:     v  => `${C.green}${fmtK(v)}${C.reset}`,
  warn:   v  => `${C.yellow}${fmtK(v)}${C.reset}`,
  img:    (a,b) => `${C.magenta}${fmtK(a)}${C.gray}/${C.reset}${C.magenta}${fmtK(b)}${C.reset}`,
  pct:    v  => `${C.cyan}${C.bold}${v}%${C.reset}`,
  label:  s  => `${C.gray}${s}${C.reset}`,
  header: s  => `${C.bold}${C.blue}${s}${C.reset}`,
  step:   s  => `${C.bold}${C.cyan}${s}${C.reset}`,
};

function fmtK(n) {
  if (n >= 1000) return (n / 1000).toFixed(1) + 'k';
  return String(n);
}

// ── Progress bar renderer ─────────────────────────────────────────────────────
// Redraws in-place using ANSI escape codes (works on any real TTY)
const BAR_WIDTH = 28;

function renderProgress({ label, done, total, imgConverted, imgTotal, errors }) {
  const pct      = total > 0 ? Math.floor((done / total) * 100) : 0;
  const filled   = Math.round((pct / 100) * BAR_WIDTH);
  const empty    = BAR_WIDTH - filled;
  const dots     = '.'.repeat(Math.min(filled, 6));          // trailing animation dots
  const bar      = `${C.green}${'█'.repeat(filled)}${C.reset}${C.gray}${'░'.repeat(empty)}${C.reset}`;

  const imgLine  = !SKIP_IMAGES
    ? `  ${fmt.label('🖼  Imgs')}  ${fmt.img(imgConverted, imgTotal)}  ${C.gray}converted${C.reset}`
    : '';

  const errPart  = errors > 0 ? `  ${fmt.warn('⚠')} ${fmt.warn(errors)} ${C.gray}err${C.reset}` : '';

  // Single line, rewritten in place
  process.stdout.write(
    `\r  ${fmt.step(label.padEnd(10))}` +
    `  [${bar}]  ${fmt.pct(String(pct).padStart(3))}` +
    `${dots.padEnd(6, ' ')}` +
    `  ${fmt.label('Done')} ${fmt.ok(done)}${C.gray}/${C.reset}${fmt.num(total)}` +
    imgLine +
    errPart +
    '   '   // trailing spaces to clear any leftover chars
  );
}

// ── Helpers ───────────────────────────────────────────────────────────────────
function ensureDir(p) {
  const d = dirname(p);
  if (!existsSync(d)) mkdirSync(d, { recursive: true });
}
function ensureDirDirect(p) {
  if (!existsSync(p)) mkdirSync(p, { recursive: true });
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

// Pool with live progress callback — captures per-task errors
async function pool(tasks, concurrency, onTick) {
  let i = 0, done = 0, ok = 0, fail = 0;
  const errors = []; // { index, error }
  async function next() {
    while (i < tasks.length) {
      const idx  = i;
      const task = tasks[i++];
      try { await task(); ok++; }
      catch (e) { fail++; errors.push({ index: idx, message: e?.message || String(e) }); }
      done++;
      onTick?.(done, tasks.length);
    }
  }
  await Promise.all(Array.from({ length: concurrency }, next));
  return { ok, fail, errors };
}

// ── Image resolver ────────────────────────────────────────────────────────────
async function resolveImage(originalImageUrl, slug) {
  if (!originalImageUrl) return { imageUrl: originalImageUrl };

  // Already local from a previous run
  if (originalImageUrl.includes('/imagesDL/')) {
    return { imageUrl: originalImageUrl };
  }

  const webpFilename  = `${slug}.webp`;
  const webpLocalPath = join(IMAGES_DIR, webpFilename);
  const webpPublicUrl = `https://gsm-api.oliwebd.workers.dev/imagesDL/${webpFilename}`;

  // WebP already exists locally — just rewrite URL
  if (existsSync(webpLocalPath)) {
    return { imageUrl: webpPublicUrl, imageUrl_original: originalImageUrl };
  }

  // Download + convert
  const res = await fetch(originalImageUrl, {
    headers: {
      'User-Agent': 'Mozilla/5.0 (compatible; StaticGenerator/1.0)',
      'Referer':    'https://www.gsmarena.com/',
    },
  });
  if (!res.ok) throw new Error(`Image fetch HTTP ${res.status}`);

  const buffer = Buffer.from(await res.arrayBuffer());
  await sharp(buffer).webp({ quality: 85 }).toFile(webpLocalPath);

  return { imageUrl: webpPublicUrl, imageUrl_original: originalImageUrl };
}

// ── Banner ────────────────────────────────────────────────────────────────────
const line = `${C.gray}${'─'.repeat(62)}${C.reset}`;
console.log('');
console.log(line);
console.log(`  ${C.bold}${C.cyan}⚡  GSM Fast-API  →  Static Snapshot Generator${C.reset}`);
console.log(line);
console.log(`  ${fmt.label('Source     ')}  ${C.white}${BASE}${C.reset}`);
console.log(`  ${fmt.label('JSON out   ')}  ${C.white}./public/fast/api/${C.reset}`);
console.log(`  ${fmt.label('Images out ')}  ${C.white}./public/imagesDL/${C.reset}`);
console.log(`  ${fmt.label('BrandPages ')}  ${C.white}${BRAND_PAGES}${C.reset}   ${fmt.label('Concurrency')}  ${C.white}${CONCURRENCY}${C.reset}`);
console.log(`  ${fmt.label('SkipPhones ')}  ${C.white}${SKIP_PHONES}${C.reset}   ${fmt.label('SkipImages ')}  ${C.white}${SKIP_IMAGES}${C.reset}`);
console.log(line);
console.log('');

ensureDirDirect(OUT_DIR);
ensureDirDirect(IMAGES_DIR);

let totalOk = 0, totalFail = 0;
let imgConverted = 0, imgSkipped = 0, imgFail = 0;
const startTime = Date.now();

// ── Step 1: Core endpoints ────────────────────────────────────────────────────
console.log(`  ${fmt.header('STEP 1')}  ${C.gray}Core endpoints${C.reset}`);
const CORE = [
  ['/api/phones',      'phones.json'],
  ['/api/latest',      'latest.json'],
  ['/api/instores',    'instores.json'],
  ['/api/rumored',     'rumored.json'],
  ['/api/cache/stats', 'cache-stats.json'],
];
for (const [route, file] of CORE) {
  process.stdout.write(`  ${C.gray}${route.padEnd(25)}${C.reset} `);
  try {
    save(file, await fetchJSON(route));
    console.log(`${C.green}✔${C.reset}`);
    totalOk++;
  } catch (e) {
    console.log(`${C.yellow}⚠  ${e.message}${C.reset}`);
    totalFail++;
  }
}

// ── Step 2: Brands ────────────────────────────────────────────────────────────
console.log('');
console.log(`  ${fmt.header('STEP 2')}  ${C.gray}Fetching brand lists${C.reset}`);

let brands = [];
try {
  const d = await fetchJSON('/api/phones');
  brands = d?.data ?? [];
} catch (e) {
  console.log(`  ${C.yellow}⚠  Could not load brands: ${e.message}${C.reset}\n`);
}
console.log(`  ${fmt.label('Brands found')}  ${fmt.num(brands.length)}\n`);

let brandsDone = 0;
const brandResult = await pool(
  brands.map(brand => async () => {
    save(`brands/${brand.link}.json`, await fetchJSON(`/api/brands/${brand.link}?pages=${BRAND_PAGES}`));
  }),
  CONCURRENCY,
  (done, total) => {
    brandsDone = done;
    renderProgress({ label: 'Brands', done, total, imgConverted: 0, imgTotal: 0, errors: 0 });
  }
);
console.log('');  // newline after progress bar
totalOk   += brandResult.ok;
totalFail += brandResult.fail;
console.log(`  ${C.green}✔${C.reset}  ${fmt.ok(brandResult.ok)} brands saved  ${brandResult.fail > 0 ? fmt.warn(brandResult.fail) + ' failed' : ''}\n`);

// ── Step 3: Individual phones ─────────────────────────────────────────────────
if (!SKIP_PHONES) {
  console.log(`  ${fmt.header('STEP 3')}  ${C.gray}Fetching individual phones${C.reset}`);

  const allSlugs = new Set();
  for (const brand of brands) {
    try {
      const raw = JSON.parse(readFileSync(join(OUT_DIR, `brands/${brand.link}.json`), 'utf8'));
      for (const p of raw?.data?.phones ?? []) {
        if (p.link) allSlugs.add(p.link);
      }
    } catch { /* skip missing brand snapshot */ }
  }

  const slugList = [...allSlugs];
  const imgTotal = slugList.length;
  console.log(`  ${fmt.label('Phones found')}  ${fmt.num(slugList.length)}\n`);

  const phoneResult = await pool(
    slugList.map((slug, idx) => async () => {
      let phoneData;
      try {
        phoneData = await fetchJSON(`/api/phones/${slug}`);
      } catch (e) {
        throw new Error(`[fetch] ${slug} → ${e.message}`);
      }

      if (!SKIP_IMAGES && phoneData?.data?.imageUrl) {
        try {
          const { imageUrl, imageUrl_original } = await resolveImage(
            phoneData.data.imageUrl,
            phoneData.data.slug || slug
          );
          if (imageUrl_original) {
            phoneData.data.imageUrl          = imageUrl;
            phoneData.data.imageUrl_original = imageUrl_original;
            imgConverted++;
          } else {
            imgSkipped++;
          }
        } catch (e) {
          imgFail++;
          // image failure is non-fatal — still save the JSON with original URL
        }
      }

      try {
        save(`phones/${slug}.json`, phoneData);
      } catch (e) {
        throw new Error(`[save] ${slug} → ${e.message}`);
      }
    }),
    CONCURRENCY,
    (done, total) => {
      renderProgress({
        label:        'Phones',
        done,
        total,
        imgConverted: imgConverted + imgSkipped,
        imgTotal,
        errors:       totalFail + imgFail,
      });
    }
  );

  console.log('');  // newline after progress bar
  totalOk   += phoneResult.ok;
  totalFail += phoneResult.fail;

  console.log(`  ${C.green}✔${C.reset}  ${fmt.ok(phoneResult.ok)} phones saved  ${phoneResult.fail > 0 ? fmt.warn(phoneResult.fail) + ' failed' : ''}`);

  // ── Print failure reasons ──────────────────────────────────────────────────
  if (phoneResult.errors.length > 0) {
    console.log('');
    console.log(`  ${fmt.header('FAILURES')}  ${C.gray}(${phoneResult.errors.length} phones)${C.reset}`);

    // Group errors by reason pattern for a cleaner summary
    const grouped = {};
    for (const { message } of phoneResult.errors) {
      // Extract short reason: first bracketed tag + HTTP status or keyword
      const reasonMatch = message.match(/\[(fetch|save)\].*?(HTTP \d+|ECONNREFUSED|ETIMEDOUT|ENOTFOUND|invalid|timeout|reset|refused)/i);
      const reason = reasonMatch ? reasonMatch[0].replace(/\[.*?\]\s+\S+\s+→\s+/, '') : message.slice(0, 60);
      grouped[reason] = (grouped[reason] || 0) + 1;
    }

    // Print grouped summary
    console.log(`  ${C.gray}${'─'.repeat(50)}${C.reset}`);
    for (const [reason, count] of Object.entries(grouped).sort((a,b) => b[1] - a[1])) {
      console.log(`  ${C.yellow}⚠${C.reset}  ${C.white}${String(count).padStart(4)}x${C.reset}  ${C.gray}${reason}${C.reset}`);
    }

    // Print individual slugs (max 40 to avoid flood)
    console.log('');
    console.log(`  ${C.gray}Individual failures (showing up to 40):${C.reset}`);
    console.log(`  ${C.gray}${'─'.repeat(50)}${C.reset}`);
    const show = phoneResult.errors.slice(0, 40);
    for (const { message } of show) {
      console.log(`  ${C.yellow}·${C.reset} ${C.gray}${message.slice(0, 80)}${C.reset}`);
    }
    if (phoneResult.errors.length > 40) {
      console.log(`  ${C.gray}  ... and ${phoneResult.errors.length - 40} more${C.reset}`);
    }
  }

  if (!SKIP_IMAGES) {
    console.log('');
    console.log(`  ${fmt.header('IMAGES')}`);
    console.log(`  ${C.green}✔${C.reset}  Converted  ${fmt.ok(imgConverted)}`);
    console.log(`  ${C.gray}⏭${C.reset}  Skipped    ${fmt.num(imgSkipped)}  ${C.gray}(already local)${C.reset}`);
    if (imgFail > 0)
      console.log(`  ${C.yellow}⚠${C.reset}  Failed     ${fmt.warn(imgFail)}`);
  }

} else {
  console.log(`  ${C.gray}STEP 3  skipped  (SKIP_PHONES=true)${C.reset}`);
}

// ── Done ──────────────────────────────────────────────────────────────────────
const elapsed = ((Date.now() - startTime) / 1000).toFixed(1);
console.log('');
console.log(line);
console.log(`  ${C.bold}${C.green}✔  Done${C.reset}  ${fmt.label('in')} ${C.white}${elapsed}s${C.reset}   ${fmt.label('Snapshots')} ${fmt.ok(totalOk)}   ${totalFail > 0 ? fmt.label('Skipped') + ' ' + fmt.warn(totalFail) : ''}`);
console.log(`  ${C.gray}Next →${C.reset}  ${C.white}pnpm run deploy${C.reset}`);
console.log(line);
console.log('');
