// src/index.ts — Cloudflare Worker entry point

// @ts-ignore — Wrangler text module rule
import builtCss from './styles.built.css';
import { json, corsHeaders } from './lib/router';
import { parseHome, parseBrand, parsePhoneData, parseLatestDevices, parseInStoresNow } from './lib/scraping';
import { pruneExpiredCache } from './lib/cache';
import { logError } from './lib/logError';
import type { Env, ApiResponse } from './types';

export default {
  async fetch(request: Request, env: Env, _ctx: ExecutionContext): Promise<Response> {
    const url = new URL(request.url);
    const { pathname } = url;

    // ── CORS preflight ───────────────────────────────────────────────────────
    if (request.method === 'OPTIONS') return corsHeaders();

    // ── Dashboard UI ─────────────────────────────────────────────────────────
    if (pathname === '/') {
      return new Response(getDashboardHTML(), {
        headers: { 'Content-Type': 'text/html; charset=utf-8' },
      });
    }

    // ── Global Security: /api/* requires ADMIN_KEY ──────────────────────────
    // /fast/api/* and the Dashboard (/) remain public.
    if (pathname.startsWith('/api/')) {
      const key = url.searchParams.get('key');
      if (key !== env.ADMIN_KEY) {
        return json<ApiResponse>({
          success: false,
          error: 'Unauthorized: Standard API requires a valid admin ?key=',
          hint: 'Use the High Performance /fast/api/ for public access',
          timestamp: new Date().toISOString(),
        }, 401);
      }
    }

    try {
      // ── GET /api/phones ───────────────────────────────────────────────────
      if (pathname === '/api/phones' && request.method === 'GET') {
        const forceRefresh = url.searchParams.get('refresh') === 'true';
        const data = await parseHome(env, forceRefresh);
        return json<ApiResponse<typeof data>>({ success: true, data, cached: !forceRefresh, timestamp: new Date().toISOString() });
      }

      // ── GET /api/latest ────────────────────────────────────────────────────
      if (pathname === '/api/latest' && request.method === 'GET') {
        const forceRefresh = url.searchParams.get('refresh') === 'true';
        const data = await parseLatestDevices(env, forceRefresh);
        return json<ApiResponse<typeof data>>({ success: true, data, cached: !forceRefresh, timestamp: new Date().toISOString() });
      }

      // ── GET /api/instores ──────────────────────────────────────────────────
      if (pathname === '/api/instores' && request.method === 'GET') {
        const forceRefresh = url.searchParams.get('refresh') === 'true';
        const data = await parseInStoresNow(env, forceRefresh);
        return json<ApiResponse<typeof data>>({ success: true, data, cached: !forceRefresh, timestamp: new Date().toISOString() });
      }

      // ── GET /api/brands/:brand ─────────────────────────────────────────────
      const brandMatch = pathname.match(/^\/api\/brands\/([^/]+)$/);
      if (brandMatch && request.method === 'GET') {
        const forceRefresh = url.searchParams.get('refresh') === 'true';
        const pagesStr = url.searchParams.get('pages') || url.searchParams.get('page') || '1';
        // Handle "1-3" or just "3"
        const pages = pagesStr.includes('-')
          ? parseInt(pagesStr.split('-')[1], 10)
          : parseInt(pagesStr, 10);
        const depth = Math.max(1, isNaN(pages) ? 1 : pages);
        const brand = decodeURIComponent(brandMatch[1]);
        const data = await parseBrand(env, brand, forceRefresh, depth);
        return json<ApiResponse<typeof data>>({ success: true, data, cached: !forceRefresh, timestamp: new Date().toISOString() });
      }

      // ── GET /api/rumored ───────────────────────────────────────────────────
      if (pathname === '/api/rumored' && request.method === 'GET') {
        const forceRefresh = url.searchParams.get('refresh') === 'true';
        const pagesStr = url.searchParams.get('pages') || url.searchParams.get('page') || '1';
        const pages = parseInt(pagesStr, 10);
        const depth = Math.max(1, isNaN(pages) ? 1 : pages);
        const data = await parseBrand(env, 'rumored', forceRefresh, depth);
        return json<ApiResponse<typeof data>>({ success: true, data, cached: !forceRefresh, timestamp: new Date().toISOString() });
      }

      // ── GET /api/phones/:slug ──────────────────────────────────────────────
      const phoneMatch = pathname.match(/^\/api\/phones\/([^/]+)$/);
      if (phoneMatch && request.method === 'GET') {
        const forceRefresh = url.searchParams.get('refresh') === 'true';
        const slug = decodeURIComponent(phoneMatch[1]);
        const data = await parsePhoneData(env, slug, forceRefresh);
        return json<ApiResponse<typeof data>>({ success: true, data, cached: !forceRefresh, timestamp: new Date().toISOString() });
      }

      // ── GET /api/cache/stats ───────────────────────────────────────────────
      if (pathname === '/api/cache/stats' && request.method === 'GET') {
        const now = Math.floor(Date.now() / 1000);
        const total = await env.DB.prepare('SELECT COUNT(*) as count FROM cache').first<{ count: number }>();
        const live = await env.DB.prepare('SELECT COUNT(*) as count FROM cache WHERE expires_at > ?').bind(now).first<{ count: number }>();
        const expired = await env.DB.prepare('SELECT COUNT(*) as count FROM cache WHERE expires_at <= ?').bind(now).first<{ count: number }>();
        return json<ApiResponse<object>>({
          success: true,
          data: { total: total?.count ?? 0, live: live?.count ?? 0, expired: expired?.count ?? 0 },
          timestamp: new Date().toISOString(),
        });
      }

      // ── POST /api/cache/prune ──────────────────────────────────────────────
      if (pathname === '/api/cache/prune' && request.method === 'POST') {
        const deleted = await pruneExpiredCache(env.DB);
        return json<ApiResponse<{ deleted: number }>>({ success: true, data: { deleted }, timestamp: new Date().toISOString() });
      }

      // ── DELETE /api/cache ──────────────────────────────────────────────────
      if (pathname === '/api/cache' && request.method === 'DELETE') {
        await env.DB.prepare('DELETE FROM cache').run();
        return json<ApiResponse<{ message: string }>>({ success: true, data: { message: 'All cache cleared' }, timestamp: new Date().toISOString() });
      }

      // ── GET /api/logs ─────────────────────────────────────────────────────
      if (pathname === '/api/logs' && request.method === 'GET') {
        const logs = await env.DB.prepare('SELECT * FROM error_log ORDER BY created_at DESC LIMIT 20').all();
        return json<ApiResponse<typeof logs.results>>({ success: true, data: logs.results, timestamp: new Date().toISOString() });
      }

      // ── 404 ───────────────────────────────────────────────────────────────
      return json<ApiResponse>({ success: false, error: `Route not found: ${pathname}`, timestamp: new Date().toISOString() }, 404);

    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : 'Internal server error';
      await logError(env.DB, 'Unhandled Worker error', err, { pathname });
      return json<ApiResponse>({ success: false, error: message, timestamp: new Date().toISOString() }, 500);
    }
  },

  async scheduled(_event: ScheduledController, env: Env, _ctx: ExecutionContext): Promise<void> {
    const deleted = await pruneExpiredCache(env.DB);
    console.log(`[scheduled] Pruned ${deleted} expired cache entries`);
  },
} satisfies ExportedHandler<Env>;

// ---------------------------------------------------------------------------
// Dashboard — Tailwind v4 CDN · fonts via @theme · zero inline styles
// ---------------------------------------------------------------------------
function getDashboardHTML(): string {

  const stats: [string, string][] = [
    ['3139', 'Static'],
    ['12', 'Rumors'],
    ['13ms', 'Latency'],
    ['6h/72h', 'TTL'],
    ['v2', 'API'],
  ];

  type Endpoint = { method: string; path: string; desc: string; example: string };
  const endpoints: Endpoint[] = [
    { method: 'GET', path: '/fast/api/phones.json', desc: 'All brands list · zero latency', example: '{ "success": true, "data": [{ "link": "samsung-phones-9", "name": "Samsung" }, ...] }' },
    { method: 'GET', path: '/fast/api/latest.json', desc: 'Latest devices snapshot', example: '{ "success": true, "data": [...] }' },
    { method: 'GET', path: '/fast/api/rumored.json', desc: 'Rumored devices snapshot', example: '{ "success": true, "data": [...] }' },
    { method: 'GET', path: '/fast/api/brands/:brand.json', desc: 'Phones in a brand', example: 'Example: /fast/api/brands/samsung-phones-9.json' },
    { method: 'GET', path: '/fast/api/phones/:slug.json', desc: 'Full device specifications', example: 'Example: /fast/api/phones/samsung_galaxy_s25-13610.json' },
  ];


  const infra: [string, string, string][] = [
    ['<svg class="w-6 h-6 text-amber-500" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polygon points="13 2 3 14 12 14 11 22 21 10 12 10 13 2"/></svg>', 'Cloudflare Workers', 'Edge runtime · zero cold starts · 200+ PoPs'],
    ['<svg class="w-6 h-6 text-blue-500" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><ellipse cx="12" cy="5" rx="9" ry="3"/><path d="M3 5v14c0 1.66 4.03 3 9 3s9-1.34 9-3V5"/><path d="M3 12c0 1.66 4.03 3 9 3s9-1.34 9-3"/></svg>', 'D1 Database', 'SQLite at the edge · 6h / 72h hybrid TTL'],
    ['<svg class="w-6 h-6 text-emerald-500" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="11" cy="11" r="8"/><path d="m21 21-4.3-4.3"/></svg>', 'Cheerio Parser', 'Bundled via Wrangler · specs, price, variants'],
    ['<svg class="w-6 h-6 text-indigo-500" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><line x1="12" x2="12" y1="2" y2="22"/><path d="M17 5H9.5a3.5 3.5 0 0 0 0 7h5a3.5 3.5 0 0 1 0 7H6"/></svg>', 'Price Engine', 'EUR → BDT · rate & markup via env vars'],
    ['<svg class="w-6 h-6 text-cyan-500" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8"/><path d="M3 3v5h5"/></svg>', 'Force Refresh', '?refresh=true bypasses + overwrites cache'],
    ['<svg class="w-6 h-6 text-rose-500" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><polyline points="12 6 12 12 16 14"/></svg>', 'Scheduled Pruning', 'Cron trigger auto-expires stale D1 rows daily'],
  ];

  const edgeFeatures: [string, string][] = [
    ['Cached by Cloudflare', 'Optimized edge-level caching for sub-millisecond response times'],
    ['Served from worldwide edge', 'Requests handled by the nearest of 200+ global data centers'],
    ['Returned as JSON', 'Standardized, machine-readable data for any application'],
    ['Delivered via HTTP/2', 'Modern multiplexed protocol for high-concurrency performance'],
  ];

  const methodClass: Record<string, string> = {
    GET: 'bg-emerald-500/10 text-emerald-400 border-emerald-500/20',
    POST: 'bg-violet-500/10 text-violet-400 border-violet-500/20',
    DELETE: 'bg-red-500/10 text-red-500 border-red-500/20',
  };

  const badge = (m: string) =>
    `<span class="shrink-0 font-mono text-[9px] font-black px-2 py-0.5 rounded border uppercase tracking-widest ${methodClass[m] ?? ''}">${m}</span>`;

  const pathHtml = (p: string) =>
    p.replace(/:(\w+)/g, '<span class="text-amber-400">:$1</span>');

  const tryPath = (p: string) =>
    p.replace(':brand', 'samsung-phones-9').replace(':slug', 'samsung_galaxy_s25-13610').replace(':asset', 'phones.json');

  const sectionLabel = (text: string) =>
    `<div class="mb-12">
      <div class="flex items-center gap-3 mb-4">
        <div class="h-px flex-1 bg-zinc-800 dark:bg-zinc-800 bg-zinc-200"></div>
        <p class="font-mono text-[10px] tracking-[0.3em] uppercase text-zinc-400 dark:text-zinc-600 font-bold">${text}</p>
        <div class="h-px flex-1 bg-zinc-800 dark:bg-zinc-800 bg-zinc-200"></div>
      </div>
    </div>`;

  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8"/>
<meta name="viewport" content="width=device-width,initial-scale=1"/>
<title>GSM-API Dashboard</title>
<link rel="preconnect" href="https://fonts.googleapis.com"/>
<link href="https://fonts.googleapis.com/css2?family=Syne:wght@400;700;800&family=JetBrains+Mono:wght@400;500&display=swap" rel="stylesheet"/>
<style>${builtCss}</style>
<script>
  (function() {
    const theme = localStorage.getItem('theme') || (window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light');
    if (theme === 'dark') document.documentElement.classList.add('dark');
  })();
</script>
</head>
<body class="bg-white dark:bg-[#050505] text-zinc-900 dark:text-zinc-100 min-h-screen font-sans antialiased selection:bg-cyan-500/30 overflow-x-hidden transition-colors duration-300">

<!-- GRID BACKGROUND -->
<div class="fixed inset-0 -z-10 pointer-events-none">
  <!-- The Grid -->
  <div class="absolute inset-0 bg-[linear-gradient(to_right,#f0f0f0_1px,transparent_1px),linear-gradient(to_bottom,#f0f0f0_1px,transparent_1px)] dark:bg-[linear-gradient(to_right,#111111_1px,transparent_1px),linear-gradient(to_bottom,#111111_1px,transparent_1px)] bg-[size:4.5rem_4.5rem]"></div>
  <!-- Glows -->
  <div class="absolute top-0 left-1/2 -translate-x-1/2 w-full h-full bg-[radial-gradient(ellipse_at_top,rgba(34,211,238,0.05),transparent_60%)] dark:bg-[radial-gradient(ellipse_at_top,rgba(34,211,238,0.1),transparent_60%)]"></div>
  <div class="absolute bottom-0 right-0 w-[500px] h-[500px] bg-[radial-gradient(circle_at_center,rgba(139,92,246,0.03),transparent_70%)] dark:bg-[radial-gradient(circle_at_center,rgba(139,92,246,0.05),transparent_70%)] blur-[100px]"></div>
</div>

<!-- NAV -->
<nav class="sticky top-0 z-50 border-b border-zinc-200 dark:border-zinc-800 bg-white/80 dark:bg-zinc-950/80 backdrop-blur-sm transition-colors">
  <div class="max-w-5xl mx-auto px-6 py-4 flex items-center justify-between">
    <div class="flex items-center gap-3">
      <span class="text-xl font-extrabold tracking-tight text-zinc-900 dark:text-white">GSM<span class="text-cyan-500">API</span></span>
      <span class="font-mono text-xs px-2 py-0.5 rounded-full bg-cyan-500/10 text-cyan-500 border border-cyan-500/20">v2</span>
    </div>
    <div class="flex items-center gap-6">
      <button onclick="toggleTheme()" class="p-2 rounded-full hover:bg-zinc-100 dark:hover:bg-zinc-900 transition-colors text-zinc-500 dark:text-zinc-400" title="Toggle Theme">
        <svg id="sun-icon" class="w-5 h-5 hidden dark:block" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="4"/><path d="M12 2v2"/><path d="M12 20v2"/><path d="m4.93 4.93 1.41 1.41"/><path d="m17.66 17.66 1.41 1.41"/><path d="M2 12h2"/><path d="M20 12h2"/><path d="m6.34 17.66-1.41 1.41"/><path d="m19.07 4.93-1.41 1.41"/></svg>
        <svg id="moon-icon" class="w-5 h-5 block dark:hidden" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3a6 6 0 0 0 9 9 9 9 0 1 1-9-9Z"/></svg>
      </button>
      <span class="flex items-center gap-1.5 font-mono text-xs text-emerald-500">
        <span class="size-1.5 rounded-full bg-emerald-500 animate-pulse"></span>Live
      </span>
    </div>
  </div>
</nav>

<!-- HERO -->
<div class="max-w-5xl mx-auto px-6 pt-32 pb-24 text-center">
  <div class="relative inline-block mb-6">
    <div class="absolute inset-0 bg-cyan-500/20 blur-2xl rounded-full"></div>
    <span class="relative font-mono text-[10px] font-black uppercase tracking-[0.3em] px-4 py-1.5 rounded-full border border-cyan-500/30 bg-cyan-500/10 text-cyan-500">
      v2.0 · Edge Optimized
    </span>
  </div>
  
  <h1 class="text-[60px] md:text-[100px] lg:text-[130px] font-black tracking-[-0.05em] leading-[0.8] uppercase mb-8">
    <span class="text-zinc-900 dark:text-white inline-block hover:scale-[1.02] transition-transform duration-500 drop-shadow-sm">GSM</span>
    <span class="text-cyan-500 inline-block hover:scale-[1.02] transition-transform duration-500 drop-shadow-[0_0_30px_rgba(34,211,238,0.3)]">API</span>
    <span class="text-zinc-300 dark:text-zinc-800 italic text-4xl md:text-6xl lg:text-7xl ml-2">V2</span>
  </h1>
  
  <p class="text-zinc-500 dark:text-zinc-400 font-mono text-sm max-w-2xl mx-auto leading-relaxed mb-12">
    The ultimate high-performance phone database API. 
    <span class="block mt-1 opacity-60">Global D1 caching · Real-time BDT conversion · Cheerio-powered edge parsing</span>
  </p>
  
  <div class="flex flex-col sm:flex-row items-center justify-center gap-4">
    <a href="#try" class="w-full sm:w-auto px-10 py-4 rounded-xl bg-cyan-500 text-white dark:text-zinc-950 font-black text-xs uppercase tracking-widest hover:bg-cyan-400 hover:scale-105 active:scale-95 transition-all flex items-center justify-center gap-3 shadow-[0_20px_40px_-15px_rgba(34,211,238,0.5)]">
      <svg class="w-4 h-4" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M5 12h14"/><path d="m12 5 7 7-7 7"/></svg> 
      Launch Live Test
    </a>
    <button onclick="loadPreset('GET','/fast/api/rumored.json')" class="w-full sm:w-auto px-10 py-4 rounded-xl bg-amber-500/10 border border-amber-500/30 text-amber-500 font-black text-xs uppercase tracking-widest hover:bg-amber-500/20 hover:scale-105 active:scale-95 transition-all flex items-center justify-center gap-3 shadow-[0_20px_40px_-15px_rgba(245,158,11,0.2)]">
      <svg class="w-4 h-4" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><path d="M12 16v-4"/><path d="M12 8h.01"/></svg>
      Rumored Test
    </button>
    <a href="#endpoints" class="w-full sm:w-auto px-10 py-4 rounded-xl border border-zinc-200 dark:border-zinc-800 text-zinc-600 dark:text-zinc-300 font-bold text-xs uppercase tracking-widest hover:bg-zinc-50 dark:hover:bg-zinc-900 hover:border-zinc-300 dark:hover:border-zinc-700 transition-all">
      API Reference
    </a>
  </div>
</div>

<!-- STATS -->
<div class="max-w-5xl mx-auto px-6 pb-20">
  <div class="grid grid-cols-2 sm:grid-cols-5 gap-4">
    ${stats.map(([v, l]) => `
    <div class="bg-white/50 dark:bg-zinc-900/20 border border-zinc-200 dark:border-white/5 rounded-xl p-6 backdrop-blur-sm group hover:border-cyan-500/30 transition-all shadow-sm">
      <div class="text-3xl font-black text-cyan-600 dark:text-cyan-400 tracking-tighter mb-1">${v}</div>
      <div class="font-mono text-[9px] text-zinc-400 dark:text-zinc-600 uppercase tracking-[0.2em] font-bold group-hover:text-zinc-600 dark:group-hover:text-zinc-400 transition-colors">${l}</div>
    </div>`).join('')}
  </div>
</div>

<!-- CACHE CONTROLS -->
<div class="max-w-5xl mx-auto px-6 pb-20">
  <div class="flex gap-4 items-center">
    <button onclick="cacheAction('prune')" class="px-6 py-2 rounded-md bg-white dark:bg-zinc-900/50 border border-zinc-200 dark:border-zinc-800 text-zinc-600 dark:text-zinc-300 text-[10px] font-bold uppercase tracking-widest hover:bg-zinc-50 dark:hover:bg-zinc-800 transition-all flex items-center gap-2 shadow-sm">
      <span class="text-orange-500 dark:text-orange-400">✓</span> Prune Expired
    </button>
    <button onclick="cacheAction('clear')" class="px-6 py-2 rounded-md bg-red-50 dark:bg-red-900/10 border border-red-100 dark:border-red-900/30 text-red-600 dark:text-red-500 text-[10px] font-bold uppercase tracking-widest hover:bg-red-100 dark:hover:bg-red-900/20 transition-all flex items-center gap-2 shadow-sm">
      <span class="text-red-600">🗑</span> Clear All Cache
    </button>
    <span id="cache-result" class="font-mono text-[10px] text-zinc-400 dark:text-zinc-600 ml-4 font-bold uppercase tracking-widest"></span>
  </div>
</div>

<!-- ENDPOINTS -->
<div id="endpoints" class="max-w-5xl mx-auto px-6 pb-24">
  <div class="flex items-center justify-between mb-10 pb-4 border-b border-zinc-200 dark:border-white/5">
    <div class="space-y-1">
      <p class="font-mono text-[10px] tracking-[0.4em] uppercase text-cyan-600 dark:text-cyan-400/60 font-black">Endpoints</p>
      <h2 class="text-2xl font-black tracking-tight text-zinc-900 dark:text-white uppercase">API Reference</h2>
    </div>
    <button onclick="copyAllUrls()" class="group relative px-6 py-2.5 rounded-full bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-white/10 overflow-hidden transition-all hover:border-cyan-500/50 shadow-sm hover:shadow-cyan-500/10">
      <div class="absolute inset-0 bg-gradient-to-tr from-cyan-500/10 to-transparent opacity-0 group-hover:opacity-100 transition-opacity"></div>
      <span class="relative font-mono text-[10px] font-black text-zinc-500 dark:text-zinc-400 group-hover:text-cyan-600 dark:group-hover:text-cyan-400 uppercase tracking-widest flex items-center gap-2">
        <svg class="w-3.5 h-3.5" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><rect width="14" height="14" x="8" y="8" rx="2" ry="2"/><path d="M4 16c-1.1 0-2-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2"/></svg>
        Copy API Reference
      </span>
    </button>
  </div>
  
  <div class="space-y-2">
    ${endpoints.map((ep, i) => `
    <div class="group relative bg-[#fcfcfc] dark:bg-[#080808] border border-zinc-200 dark:border-white/5 rounded-2xl overflow-hidden transition-all hover:bg-white dark:hover:bg-[#0a0a0a] hover:border-zinc-300 dark:hover:border-white/10 shadow-sm hover:shadow-xl hover:shadow-black/5 dark:hover:shadow-black/50">
      <!-- Glow Ornament -->
      <div class="absolute -left-10 -top-10 w-40 h-40 bg-cyan-500/5 blur-[40px] opacity-0 group-hover:opacity-100 transition-opacity"></div>
      
      <button onclick="document.getElementById('ep-${i}').classList.toggle('hidden')"
        class="w-full flex items-center gap-4 px-6 py-5 text-left relative z-10 transition-colors">
        <div class="shrink-0 transition-transform group-hover:scale-105">${badge(ep.method)}</div>
        <div class="flex-1 min-w-0">
          <code class="block font-mono text-sm text-zinc-800 dark:text-zinc-100 tracking-tight mb-0.5 group-hover:text-cyan-600 dark:group-hover:text-cyan-400 transition-colors uppercase font-bold">${pathHtml(ep.path)}</code>
          <p class="font-mono text-[9px] text-zinc-400 dark:text-zinc-600 uppercase tracking-[0.1em] font-black opacity-60">
            ${ep.desc}
          </p>
        </div>
        <div class="text-zinc-300 dark:text-zinc-800 group-hover:text-zinc-500 transition-colors">
          <svg class="w-4 h-4" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><path d="m6 9 6 6 6-6"/></svg>
        </div>
      </button>

      <div id="ep-${i}" class="hidden border-t border-zinc-100 dark:border-white/5 bg-zinc-50/50 dark:bg-[#050505]/80">
        <div class="p-8">
          <div class="grid grid-cols-1 lg:grid-cols-12 gap-10">
            <div class="lg:col-span-7 space-y-4">
              <div class="flex items-center gap-3">
                <div class="w-1 h-3 bg-cyan-500 rounded-full"></div>
                <h4 class="font-mono text-[10px] text-zinc-500 dark:text-zinc-500 uppercase tracking-widest font-black">Data Structure</h4>
              </div>
              <div class="bg-white dark:bg-black/50 border border-zinc-200 dark:border-white/5 rounded-xl p-6 relative shadow-inner">
                 <pre class="font-mono text-[11px] text-sky-600 dark:text-sky-400/90 leading-relaxed overflow-x-auto whitespace-pre selection:bg-cyan-500/30">${ep.example}</pre>
                 <button onclick="copyRaw('${ep.example.replace(/\n/g, '\\n')}')" class="absolute top-4 right-4 p-2 rounded-md bg-zinc-100 dark:bg-white/5 hover:bg-zinc-200 dark:hover:bg-white/10 text-zinc-500 hover:text-zinc-900 dark:hover:text-white transition-colors">
                    <svg class="w-3.5 h-3.5" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect width="14" height="14" x="8" y="8" rx="2" ry="2"/><path d="M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2"/></svg>
                 </button>
              </div>
            </div>
            <div class="lg:col-span-5 flex flex-col justify-end items-end gap-6 text-right">
              <p class="font-mono text-[10px] text-zinc-400 dark:text-zinc-600 leading-relaxed max-w-xs uppercase font-bold tracking-wider">
                Run a direct test against this endpoint using prefilled data from our edge nodes.
              </p>
              <button onclick="loadPreset('${ep.method}','${tryPath(ep.path)}')"
                class="group flex items-center gap-3 px-8 py-3 rounded-full bg-cyan-500 text-white dark:text-zinc-950 font-black text-[10px] uppercase tracking-[2px] transition-all hover:scale-[1.02] hover:shadow-[0_10px_30px_-5px_rgba(34,211,238,0.4)]">
                Launch Live Test 
                <svg class="w-3.5 h-3.5" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M5 12h14"/><path d="m12 5 7 7-7 7"/></svg>
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>`).join('')}
  </div>
</div>

<!-- TRY IT -->
<div id="try" class="max-w-5xl mx-auto px-6 pb-16">
  ${sectionLabel('Try it live')}

  <div class="flex gap-2 flex-wrap mb-3">
    <select id="try-preset" onchange="applyPreset(this.value)"
      class="font-mono bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-700 rounded-lg px-3 py-2 text-sm text-zinc-700 dark:text-zinc-300 outline-none focus:border-cyan-500 transition-colors shadow-sm">
      <option value="">Quick-select…</option>
      <option value="GET|/fast/api/phones.json">GET /fast/api/phones.json</option>
      <option value="GET|/fast/api/latest.json">GET /fast/api/latest.json</option>
      <option value="GET|/fast/api/rumored.json">GET /fast/api/rumored.json</option>
      <option value="GET|/fast/api/brands/samsung-phones-9.json">GET /fast/api/brands/samsung</option>
      <option value="GET|/fast/api/phones/samsung_galaxy_s25-13610.json">GET /fast/api/phones/:slug</option>
    </select>
  </div>

  <div class="flex gap-2 flex-wrap mb-4">
    <select id="try-method"
      class="font-mono bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-700 rounded-lg px-3 py-2 text-sm font-bold text-zinc-700 dark:text-zinc-300 outline-none focus:border-cyan-500 transition-colors shadow-sm">
      <option>GET</option><option>POST</option><option>DELETE</option>
    </select>
    <input id="try-path" value="/fast/api/phones.json" placeholder="/fast/api/phones.json"
      class="font-mono flex-1 min-w-48 bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-700 rounded-lg px-4 py-2 text-sm text-zinc-900 dark:text-zinc-100 outline-none focus:border-cyan-500 transition-colors shadow-sm placeholder:text-zinc-300"/>
    <button onclick="tryRequest()"
      class="px-8 py-2 rounded-lg bg-cyan-500 text-white dark:text-zinc-950 font-black text-sm hover:bg-cyan-600 dark:hover:bg-cyan-400 transition-all shadow-lg shadow-cyan-500/20">Send →</button>
  </div>

  <div class="h-5 mb-3">
    <span id="try-status" class="font-mono text-xs text-emerald-600 dark:text-emerald-400 hidden font-bold"></span>
    <span id="try-status-err" class="font-mono text-xs text-red-600 dark:text-red-400 hidden font-bold"></span>
  </div>

    <div class="flex flex-col gap-2">
      <div class="flex items-center justify-between">
        <span class="font-mono text-[9px] text-zinc-400 dark:text-zinc-600 uppercase tracking-widest font-black">JSON Response</span>
        <button onclick="copyEl('try-response')" class="font-mono text-[10px] text-zinc-400 dark:text-zinc-600 hover:text-cyan-600 dark:hover:text-cyan-400 px-3 py-1 rounded bg-zinc-50 dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 transition-colors shadow-sm uppercase font-bold tracking-tighter">Copy JSON</button>
      </div>
      <pre id="try-response" class="font-mono text-xs text-sky-700 dark:text-sky-300 bg-white dark:bg-zinc-950 border border-zinc-200 dark:border-zinc-900 rounded-xl p-6 overflow-auto max-h-96 leading-relaxed whitespace-pre-wrap shadow-inner selection:bg-cyan-500/20">// Response will appear here</pre>
    </div>
</div>

  </div>
</div>

<!-- FAST API INFO -->
<div class="max-w-5xl mx-auto px-6 pb-24">
  ${sectionLabel('High Performance Edge DB')}
  <div class="relative overflow-hidden rounded-3xl bg-zinc-900 border border-zinc-800 p-8 md:p-12 shadow-2xl">
    <div class="absolute top-0 right-0 -u-32 -r-32 w-64 h-64 bg-cyan-500/10 blur-[100px] pointer-events-none"></div>
    <div class="absolute bottom-0 left-0 -u-32 -l-32 w-64 h-64 bg-violet-500/10 blur-[100px] pointer-events-none"></div>

    <div class="relative z-10 grid md:grid-cols-2 gap-12 items-center">
      <div>
        <h3 class="text-3xl font-black text-white uppercase tracking-tighter mb-6 leading-none">
         High-performance<span class="text-cyan-400">Smartphone Database API</span>
        </h3>
        <p class="text-zinc-400 font-mono text-sm leading-relaxed mb-8">
          Our global edge infrastructure ensures that your mobile application receives phone data with zero cold starts and industry-leading latency.
        </p>
        <div class="space-y-4">
          ${edgeFeatures.map(([title, desc]) => `
            <div class="flex items-start gap-3 group">
              <div class="mt-1 shrink-0 size-5 flex items-center justify-center rounded-full bg-cyan-500/20 text-cyan-400 border border-cyan-500/30 group-hover:bg-cyan-500 group-hover:text-zinc-950 transition-colors">
                <svg class="size-3" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="4" stroke-linecap="round" stroke-linejoin="round"><path d="M20 6 9 17l-5-5"/></svg>
              </div>
              <div>
                <div class="text-sm font-bold text-zinc-100 uppercase tracking-wide mb-0.5">${title}</div>
                <div class="text-[11px] font-mono text-zinc-500 leading-tight">${desc}</div>
              </div>
            </div>
          `).join('')}
        </div>
      </div>
      <div class="bg-black/40 border border-zinc-800 rounded-2xl p-6 backdrop-blur-xl shadow-inner font-mono text-[11px] text-cyan-400/80 leading-relaxed overflow-hidden">
        <div class="flex items-center gap-2 mb-4 border-b border-zinc-800 pb-3">
          <div class="size-2 rounded-full bg-red-500/50"></div>
          <div class="size-2 rounded-full bg-amber-500/50"></div>
          <div class="size-2 rounded-full bg-emerald-500/50"></div>
          <span class="ml-2 text-[9px] text-zinc-600 uppercase font-black tracking-widest">Global Edge Node</span>
        </div>
        <div class="space-y-1">
          <div class="flex justify-between"><span class="text-zinc-500">REGION</span><span>GLOBAL-W1</span></div>
          <div class="flex justify-between"><span class="text-zinc-500">PROTOCOL</span><span>HTTP/2 + TLS 1.3</span></div>
          <div class="flex justify-between"><span class="text-zinc-500">CACHE-STATE</span><span class="text-emerald-400">HIT (L1-EDGE)</span></div>
          <div class="flex justify-between"><span class="text-zinc-500">LATENCY</span><span>13ms</span></div>
          <div class="flex justify-between"><span class="text-zinc-500">COMPRESSION</span><span>BROTLI/GZIP</span></div>
          <div class="h-px bg-zinc-800 my-4"></div>
          <div class="text-[10px] text-zinc-400 mb-2 font-black tracking-tighter uppercase">Available Response Formats</div>
          <div class="grid grid-cols-2 gap-2">
            <div class="bg-white/5 border border-white/10 px-2 py-1.5 rounded flex items-center gap-2 text-[9px]">
              <span class="size-1 rounded-full bg-cyan-400"></span> JSON (DEFAULT)
            </div>
            <div class="bg-white/5 border border-white/10 px-2 py-1.5 rounded flex items-center gap-2 text-[9px]">
              <span class="size-1 rounded-full bg-zinc-500"></span> PROTOBUF
            </div>
          </div>
        </div>
      </div>
    </div>
  </div>
</div>

<!-- INFRA -->
<div class="max-w-5xl mx-auto px-6 pb-24">
  ${sectionLabel('Infrastructure')}
  <div class="grid grid-cols-2 sm:grid-cols-3 gap-4">
    ${infra.map(([icon, name, detail]) => `
    <div class="bg-white/50 dark:bg-zinc-900/40 border border-zinc-200 dark:border-zinc-800 rounded-2xl p-6 flex flex-col gap-3 backdrop-blur-sm group hover:border-zinc-300 dark:hover:border-zinc-600 transition-all shadow-sm">
      <span class="text-3xl transition-transform group-hover:scale-110 duration-500">${icon}</span>
      <span class="font-black text-xs uppercase tracking-widest text-zinc-900 dark:text-white">${name}</span>
      <span class="font-mono text-[10px] text-zinc-400 dark:text-zinc-600 leading-relaxed font-bold">${detail}</span>
    </div>`).join('')}
  </div>
</div>

<!-- FOOTER -->
<footer class="border-t border-zinc-200 dark:border-zinc-800 max-w-5xl mx-auto px-6 py-12 flex justify-between items-center flex-wrap gap-6 text-zinc-400 dark:text-zinc-600 text-[12px] font-bold uppercase mb-10">
  <span class="font-black text-zinc-900 dark:text-zinc-400">GSM<span class="text-cyan-500">API</span> · Edge Runtime</span>
  <span class="font-mono text-sm">Cloudflare Workers · D1 · Cheerio</span>
</footer>

<!-- TOAST -->
<div id="toast-ok"  class="fixed bottom-6 right-6 z-50 font-mono px-4 py-3 rounded-xl border text-sm pointer-events-none bg-zinc-900 border-emerald-500/40 text-emerald-400 opacity-0 transition-all duration-300 shadow-2xl" style="transform:translateY(1rem)"></div>
<div id="toast-err" class="fixed bottom-6 right-6 z-50 font-mono px-4 py-3 rounded-xl border text-sm pointer-events-none bg-zinc-900 border-red-500/40 text-red-400 opacity-0 transition-all duration-300 shadow-2xl" style="transform:translateY(1rem)"></div>

<script>
  const RAW_ENDPOINTS = ${JSON.stringify(endpoints)};

  // THEME ENGINE
  function toggleTheme() {
    const html = document.documentElement;
    const isDark = html.classList.toggle('dark');
    localStorage.setItem('theme', isDark ? 'dark' : 'light');
  }

  // NOTIFICATIONS
  function showToast(msg, ok) {
    const t = document.getElementById(ok ? 'toast-ok' : 'toast-err');
    const other = document.getElementById(ok ? 'toast-err' : 'toast-ok');
    other.style.opacity = '0';
    other.style.transform = 'translateY(1rem)';
    t.textContent = msg;
    t.style.opacity = '1';
    t.style.transform = 'translateY(0)';
    setTimeout(() => { t.style.opacity = '0'; t.style.transform = 'translateY(1rem)'; }, 3000);
  }

  // DASHBOARD ACTIONS
  async function cacheAction(type) {
    let keyStr = '';
    if (type === 'prune' || type === 'clear') {
      const key = prompt('Admin Key required for this action:');
      if (key === null) return; // cancelled
      keyStr = '?key=' + encodeURIComponent(key);
    }

    const el = document.getElementById('cache-result');
    el.textContent = 'Processing...';
    try {
      let url = '/api/cache' + keyStr;
      let method = 'DELETE';
      if (type === 'stats') { url = '/api/cache/stats'; method = 'GET'; }
      if (type === 'prune') { url = '/api/cache/prune' + keyStr; method = 'POST'; }

      const res = await fetch(url, { method });
      const data = await res.json();
      el.textContent = JSON.stringify(data.data || data.error || data);
      
      if (res.ok && data.success) {
        showToast('Cache ' + type + ' successful', true);
      } else {
        showToast(data.error || 'Operation failed', false);
      }
      
    } catch (e) {
      el.textContent = 'Error: ' + e.message;
      showToast('Cache operation failed', false);
    }
  }

  function loadPreset(method, path) {
    document.getElementById('try-method').value = method;
    document.getElementById('try-path').value = path;
    document.getElementById('try').scrollIntoView({ behavior: 'smooth' });
    tryRequest();
  }

  function applyPreset(v) {
    if (!v) return;
    const [m, p] = v.split('|');
    document.getElementById('try-method').value = m;
    document.getElementById('try-path').value = p;
    document.getElementById('try-fast').checked = p.startsWith('/fast/api/');
    tryRequest();
  }

  async function tryRequest() {
    const m = document.getElementById('try-method').value;
    const p = document.getElementById('try-path').value;
    const resEl = document.getElementById('try-response');
    const stEl = document.getElementById('try-status');
    const errEl = document.getElementById('try-status-err');

    resEl.textContent = '// Fetching data from edge...';
    stEl.classList.add('hidden');
    errEl.classList.add('hidden');

    const start = Date.now();
    try {
      const response = await fetch(p, { method: m });
      const latency = Date.now() - start;
      const data = await response.json();

      resEl.textContent = JSON.stringify(data, null, 2);
      stEl.textContent = 'HTTP ' + response.status + ' · ' + latency + 'ms';
      stEl.classList.remove('hidden');

      if (!response.ok) {
        errEl.textContent = 'Error: ' + (data.error || 'Request failed');
        errEl.classList.remove('hidden');
        showToast('Request failed: ' + response.status, false);
      } else {
        showToast('Success: ' + latency + 'ms', true);
      }
    } catch (err) {
      resEl.textContent = '// Error: ' + err.message;
      errEl.textContent = 'Connection failed';
      errEl.classList.remove('hidden');
      showToast('Network error', false);
    }
  }

  function copyEl(id) {
    const txt = document.getElementById(id).textContent;
    navigator.clipboard.writeText(txt)
      .then(() => showToast('Content copied!', true))
      .catch(() => showToast('Failed to copy', false));
  }

  function copyRaw(txt) {
    navigator.clipboard.writeText(txt)
      .then(() => showToast('Copied to clipboard', true))
      .catch(() => showToast('Failed to copy', false));
  }

  async function copyAllUrls() {
    const origin = window.location.origin;
    const tryPath = p => p.replace(':brand', 'samsung-phones-9').replace(':slug', 'samsung_galaxy_s25-13610');
    
    showToast('Fetching live data…', true);
    
    const results = await Promise.all(RAW_ENDPOINTS.map(async ep => {
      try {
        const res = await fetch(tryPath(ep.path), { method: ep.method });
        const data = await res.json();
        return { ep, response: JSON.stringify(data, null, 2) };
      } catch {
        return { ep, response: ep.example };
      }
    }));

    let fullText = "GSM-API v2.0 - API Reference\\n\\n";
    results.forEach(({ ep, response }) => {
      fullText += '[' + ep.method + '] ' + origin + ep.path + '\\n';
      fullText += 'Description: ' + ep.desc + '\\n';
      fullText += 'Example Response:\\n' + response + '\\n';
      fullText += '----------------------------------------\\n\\n';
    });

    navigator.clipboard.writeText(fullText.trim())
      .then(() => showToast('API Reference copied with live data!', true))
      .catch(() => showToast('Failed to copy', false));
  }

  // Enter key support for try-path
  document.getElementById('try-path')?.addEventListener('keydown', e => {
    if (e.key === 'Enter') tryRequest();
  });
</script>
</body>
</html>`;
}