#!/usr/bin/env node
// scripts/download-images.mjs
// Reads every phones/*.json snapshot and downloads + converts images to WebP.
// Skips files that are already downloaded. Processes ONE AT A TIME (sequential).
//
// Requires: npm install sharp
//
// Usage:
//   node scripts/download-images.mjs
//
// Options (env vars):
//   JSON_DIR=./public/fast/api/phones   — where phone JSON snapshots live
//   IMAGES_DIR=./public/imagesDL        — where WebP images are saved

import { writeFileSync, readFileSync, readdirSync, existsSync, mkdirSync } from 'fs';
import { join, dirname } from 'path';
import { fileURLToPath } from 'url';
import sharp from 'sharp';

const __dir = dirname(fileURLToPath(import.meta.url));

const JSON_DIR   = process.env.JSON_DIR   || join(__dir, '..', 'public', 'fast', 'api', 'phones');
const IMAGES_DIR = process.env.IMAGES_DIR || join(__dir, '..', 'public', 'imagesDL');

// ── Ensure images output directory exists ────────────────────────────────────
if (!existsSync(IMAGES_DIR)) mkdirSync(IMAGES_DIR, { recursive: true });

// ── Download + convert a single image URL to WebP ───────────────────────────
async function downloadAndConvert(imageUrl, slug) {
  const webpFilename = `${slug}.webp`;
  const webpPath     = join(IMAGES_DIR, webpFilename);

  // Already done — skip
  if (existsSync(webpPath)) {
    return { status: 'skipped', localUrl: `/imagesDL/${webpFilename}` };
  }

  // Download image as buffer
  const res = await fetch(imageUrl, {
    headers: {
      'User-Agent': 'Mozilla/5.0 (compatible; StaticGenerator/1.0)',
      'Referer':    'https://www.gsmarena.com/',
    },
  });

  if (!res.ok) throw new Error(`HTTP ${res.status}`);

  const arrayBuffer = await res.arrayBuffer();
  const inputBuffer = Buffer.from(arrayBuffer);

  // Convert to WebP in-memory via sharp (no ImageMagick needed)
  await sharp(inputBuffer)
    .webp({ quality: 85 })
    .toFile(webpPath);

  return { status: 'converted', localUrl: `/imagesDL/${webpFilename}` };
}

// ── Main ─────────────────────────────────────────────────────────────────────
console.log('\n⚡ Image Downloader & WebP Converter');
console.log(`   JSON input  : ${JSON_DIR}`);
console.log(`   Images out  : ${IMAGES_DIR}\n`);

// Read all JSON files in the phones directory
let files;
try {
  files = readdirSync(JSON_DIR).filter(f => f.endsWith('.json'));
} catch (e) {
  console.error(`❌ Cannot read JSON_DIR: ${e.message}`);
  console.error(`   Make sure you've run the snapshot generator first.`);
  process.exit(1);
}

console.log(`   Found ${files.length} JSON files\n`);

let converted = 0, skipped = 0, failed = 0;

// Process ONE AT A TIME — sequential, no concurrency
for (let i = 0; i < files.length; i++) {
  const file     = files[i];
  const jsonPath = join(JSON_DIR, file);
  const slug     = file.replace(/\.json$/, '');
  const prefix   = `  [${i + 1}/${files.length}] ${slug}`;

  let phoneData;
  try {
    phoneData = JSON.parse(readFileSync(jsonPath, 'utf8'));
  } catch (e) {
    console.log(`${prefix} ... ⚠️  JSON parse error`);
    failed++;
    continue;
  }

  const imageUrl = phoneData?.data?.imageUrl;

  // Skip if no image URL, or URL is already a local path
  if (!imageUrl) {
    console.log(`${prefix} ... ⏭️  no imageUrl`);
    skipped++;
    continue;
  }

  if (imageUrl.startsWith('/imagesDL/')) {
    console.log(`${prefix} ... ⏭️  already local`);
    skipped++;
    continue;
  }

  process.stdout.write(`${prefix} ... `);

  try {
    const { status, localUrl } = await downloadAndConvert(imageUrl, slug);

    if (status === 'skipped') {
      console.log('⏭️  already converted');
      skipped++;
    } else {
      // Rewrite imageUrl in the JSON file
      phoneData.data.imageUrl_original = imageUrl;
      phoneData.data.imageUrl          = localUrl;
      writeFileSync(jsonPath, JSON.stringify(phoneData, null, 2), 'utf8');
      console.log('✅ converted');
      converted++;
    }
  } catch (e) {
    console.log(`⚠️  failed (${e.message})`);
    failed++;
  }
}

// ── Summary ──────────────────────────────────────────────────────────────────
console.log('\n── Summary ──────────────────────────────');
console.log(`   ✅ Converted : ${converted}`);
console.log(`   ⏭️  Skipped  : ${skipped}`);
console.log(`   ⚠️  Failed   : ${failed}`);
console.log(`   📦 Total    : ${files.length}`);
console.log('\nDone!\n');
