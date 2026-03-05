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

    try {
      // ── GET /api/phones ────────────────────────────────────────────────────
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
        const pages = Math.max(1, parseInt(url.searchParams.get('pages') ?? '1', 10));
        const brand = decodeURIComponent(brandMatch[1]);
        const data = await parseBrand(env, brand, forceRefresh, pages);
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
        const total   = await env.DB.prepare('SELECT COUNT(*) as count FROM cache').first<{ count: number }>();
        const live    = await env.DB.prepare('SELECT COUNT(*) as count FROM cache WHERE expires_at > ?').bind(now).first<{ count: number }>();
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
    ['7',      'Endpoints'],
    ['6h/72h', 'Cache TTL'],
    ['D1',     'Database'],
    ['~10ms',  'Cache hit'],
    ['BDT',    'Price out'],
  ];

  type Endpoint = { method: string; path: string; desc: string; example: string };
  const endpoints: Endpoint[] = [
    { method: 'GET',    path: '/api/phones',        desc: 'All brands list · ?refresh=true',    example: '{ "success": true, "data": [{ "link": "samsung-phones-9", "name": "Samsung", "img": "" }, ...] }' },
    { method: 'GET',    path: '/api/latest',        desc: 'Latest devices sidebar',             example: '{ "success": true, "data": [{ "link": "apple_iphone_17e-14487", "name": "Apple iPhone 17e", "img": "https://..." }] }' },
    { method: 'GET',    path: '/api/instores',      desc: 'In stores now sidebar',              example: '{ "success": true, "data": [{ "link": "vivo_v70_5g-14505", "name": "vivo V70", "img": "https://..." }] }' },
    { method: 'GET',    path: '/api/brands/:brand', desc: 'Brand phones · ?pages=1–3',          example: 'Slugs: samsung-phones-9 · apple-phones-48 · xiaomi-phones-80\n\n{ "success": true, "data": { "phones": [...], "pages": 1, "totalCount": 50 } }' },
    { method: 'GET',    path: '/api/phones/:slug',  desc: 'Full specs + price · ?refresh=true', example: '{ "success": true, "data": { "modelName": "Samsung Galaxy S25",\n  "price": { "unofficial_price": 98100, "official_price": 127530 },\n  "variants": [{ "rom": "128GB", "ram": "12GB" }] } }' },
    { method: 'GET',    path: '/api/cache/stats',   desc: 'Cache row counts',                   example: '{ "success": true, "data": { "total": 42, "live": 38, "expired": 4 } }' },
    { method: 'POST',   path: '/api/cache/prune',   desc: 'Delete expired rows',                example: '{ "success": true, "data": { "deleted": 14 } }' },
    { method: 'DELETE', path: '/api/cache',         desc: 'Wipe ALL cache entries',             example: '{ "success": true, "data": { "message": "All cache cleared" } }' },
  ];

  const infra: [string, string, string][] = [
    ['⚡', 'Cloudflare Workers', 'Edge runtime · zero cold starts · 200+ PoPs'],
    ['🗄',  'D1 Database',       'SQLite at the edge · 6h / 72h hybrid TTL'],
    ['🔍', 'Cheerio Parser',    'Bundled via Wrangler · specs, price, variants'],
    ['💱', 'Price Engine',      'EUR → BDT · rate & markup via env vars'],
    ['🔄', 'Force Refresh',     '?refresh=true bypasses + overwrites cache'],
    ['🕐', 'Scheduled Pruning', 'Cron trigger auto-expires stale D1 rows daily'],
  ];

  const methodClass: Record<string, string> = {
    GET:    'bg-emerald-400/10 text-emerald-400 border-emerald-400/20',
    POST:   'bg-violet-400/10  text-violet-400  border-violet-400/20',
    DELETE: 'bg-red-400/10    text-red-400     border-red-400/20',
  };

  const badge = (m: string) =>
    `<span class="shrink-0 font-mono text-xs font-bold px-2.5 py-1 rounded-md border ${methodClass[m] ?? ''}">${m}</span>`;

  const pathHtml = (p: string) =>
    p.replace(/:(\w+)/g, '<span class="text-amber-400">:$1</span>');

  const tryPath = (p: string) =>
    p.replace(':brand', 'samsung-phones-9').replace(':slug', 'samsung_galaxy_s25-13610');

  const sectionLabel = (text: string) =>
    `<p class="font-mono text-xs tracking-widest uppercase text-zinc-500 mb-4 pb-3 border-b border-zinc-800">${text}</p>`;

  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8"/>
<meta name="viewport" content="width=device-width,initial-scale=1"/>
<title>GSM-API Dashboard</title>
<link rel="preconnect" href="https://fonts.googleapis.com"/>
<link href="https://fonts.googleapis.com/css2?family=Syne:wght@400;700;800&family=JetBrains+Mono:wght@400;500&display=swap" rel="stylesheet"/>
<style>${builtCss}</style>
</head>
<body class="bg-zinc-950 text-zinc-100 min-h-screen font-sans antialiased">

<!-- NAV -->
<nav class="sticky top-0 z-50 border-b border-zinc-800 bg-zinc-950/80 backdrop-blur-sm">
  <div class="max-w-5xl mx-auto px-6 py-4 flex items-center justify-between">
    <div class="flex items-center gap-3">
      <span class="text-xl font-extrabold tracking-tight">GSM<span class="text-cyan-400">API</span></span>
      <span class="font-mono text-xs px-2 py-0.5 rounded-full bg-cyan-400/10 text-cyan-400 border border-cyan-400/20">v2</span>
    </div>
    <span class="flex items-center gap-1.5 font-mono text-xs text-emerald-400">
      <span class="size-1.5 rounded-full bg-emerald-400 animate-pulse"></span>Live
    </span>
  </div>
</nav>

<!-- HERO -->
<div class="max-w-5xl mx-auto px-6 pt-16 pb-10">
  <p class="font-mono text-xs tracking-widest uppercase text-cyan-400 mb-4">Cloudflare Workers + D1</p>
  <h1 class="text-5xl font-extrabold tracking-tight leading-none mb-4">
    Phone data API<br/><span class="text-zinc-500">at the edge</span>
  </h1>
  <p class="text-zinc-400 text-lg max-w-xl mb-8 leading-relaxed">D1 caching, BDT price conversion, memory variant parsing — deployed globally.</p>
  <div class="flex gap-3 flex-wrap">
    <a href="#try" class="px-5 py-2.5 rounded-lg bg-cyan-400 text-zinc-950 font-bold text-sm hover:bg-cyan-300 transition-colors">▶ Try it live</a>
    <a href="#endpoints" class="px-5 py-2.5 rounded-lg border border-zinc-700 text-zinc-300 font-semibold text-sm hover:border-cyan-400 hover:text-cyan-400 transition-colors">Endpoints ↓</a>
  </div>
</div>

<!-- STATS -->
<div class="max-w-5xl mx-auto px-6 pb-12">
  <div class="grid grid-cols-2 sm:grid-cols-5 gap-3">
    ${stats.map(([v, l]) => `
    <div class="bg-zinc-900 border border-zinc-800 rounded-xl p-4">
      <div class="text-2xl font-extrabold text-cyan-400 leading-none mb-1">${v}</div>
      <div class="font-mono text-xs text-zinc-500 uppercase tracking-widest">${l}</div>
    </div>`).join('')}
  </div>
</div>

<!-- CACHE CONTROLS -->
<div class="max-w-5xl mx-auto px-6 pb-12">
  ${sectionLabel('Cache controls')}
  <div class="flex gap-3 flex-wrap items-center">
    <button onclick="cacheAction('stats')" class="px-4 py-2 rounded-lg border border-zinc-700 text-zinc-300 text-sm font-semibold hover:border-zinc-500 transition-colors">📊 Stats</button>
    <button onclick="cacheAction('prune')" class="px-4 py-2 rounded-lg border border-zinc-700 text-zinc-300 text-sm font-semibold hover:border-zinc-500 transition-colors">🧹 Prune expired</button>
    <button onclick="cacheAction('clear')" class="px-4 py-2 rounded-lg border border-red-900 text-red-400 text-sm font-semibold hover:border-red-500 transition-colors">🗑 Clear all</button>
    <span id="cache-result" class="font-mono text-xs text-zinc-500"></span>
  </div>
</div>

<!-- ENDPOINTS -->
<div id="endpoints" class="max-w-5xl mx-auto px-6 pb-12">
  ${sectionLabel('API Reference')}
  <div class="flex flex-col gap-2">
    ${endpoints.map((ep, i) => `
    <div class="bg-zinc-900 border border-zinc-800 rounded-xl overflow-hidden">
      <button onclick="document.getElementById('ep-${i}').classList.toggle('hidden')"
        class="w-full flex items-center gap-3 px-5 py-4 text-left hover:bg-zinc-800/50 transition-colors">
        ${badge(ep.method)}
        <code class="font-mono text-sm text-zinc-100 flex-1">${pathHtml(ep.path)}</code>
        <span class="font-mono text-zinc-500 text-xs hidden sm:block">${ep.desc}</span>
        <span class="text-zinc-600 text-xs ml-1">▾</span>
      </button>
      <div id="ep-${i}" class="hidden border-t border-zinc-800 px-5 py-4 bg-zinc-950/50">
        <p class="font-mono text-xs text-zinc-500 uppercase tracking-widest mb-2">Example response</p>
        <pre class="font-mono text-xs text-sky-300 bg-zinc-900 border border-zinc-800 rounded-lg p-4 overflow-x-auto whitespace-pre-wrap leading-relaxed">${ep.example}</pre>
        <button onclick="loadPreset('${ep.method}','${tryPath(ep.path)}')"
          class="mt-3 font-mono text-xs px-3 py-1.5 rounded-md bg-cyan-400/10 border border-cyan-400/20 text-cyan-400 hover:bg-cyan-400/20 transition-colors">
          Try this →
        </button>
      </div>
    </div>`).join('')}
  </div>
</div>

<!-- TRY IT -->
<div id="try" class="max-w-5xl mx-auto px-6 pb-16">
  ${sectionLabel('Try it live')}

  <div class="flex gap-2 flex-wrap mb-3">
    <select id="try-preset" onchange="applyPreset(this.value)"
      class="font-mono bg-zinc-900 border border-zinc-700 rounded-lg px-3 py-2 text-sm text-zinc-300 outline-none focus:border-cyan-400 transition-colors">
      <option value="">Quick-select…</option>
      <option value="GET|/api/phones">GET /api/phones</option>
      <option value="GET|/api/latest">GET /api/latest</option>
      <option value="GET|/api/instores">GET /api/instores</option>
      <option value="GET|/api/cache/stats">GET /api/cache/stats</option>
      <option value="GET|/api/brands/samsung-phones-9">GET /api/brands/samsung</option>
      <option value="GET|/api/brands/apple-phones-48">GET /api/brands/apple</option>
      <option value="GET|/api/brands/xiaomi-phones-80">GET /api/brands/xiaomi</option>
      <option value="GET|/api/phones/samsung_galaxy_s25-13610">GET /api/phones/:slug</option>
      <option value="POST|/api/cache/prune">POST /api/cache/prune</option>
      <option value="DELETE|/api/cache">DELETE /api/cache</option>
    </select>
  </div>

  <div class="flex gap-2 flex-wrap mb-4">
    <select id="try-method"
      class="font-mono bg-zinc-900 border border-zinc-700 rounded-lg px-3 py-2 text-sm font-bold text-zinc-300 outline-none focus:border-cyan-400 transition-colors">
      <option>GET</option><option>POST</option><option>DELETE</option>
    </select>
    <input id="try-path" value="/api/phones" placeholder="/api/phones"
      class="font-mono flex-1 min-w-48 bg-zinc-900 border border-zinc-700 rounded-lg px-4 py-2 text-sm text-zinc-100 outline-none focus:border-cyan-400 transition-colors"/>
    <button onclick="tryRequest()"
      class="px-5 py-2 rounded-lg bg-cyan-400 text-zinc-950 font-bold text-sm hover:bg-cyan-300 transition-colors">Send →</button>
  </div>

  <div class="h-5 mb-3">
    <span id="try-status" class="font-mono text-xs text-emerald-400 hidden"></span>
    <span id="try-status-err" class="font-mono text-xs text-red-400 hidden"></span>
  </div>

  <div class="grid grid-cols-1 lg:grid-cols-2 gap-4">
    <div class="flex flex-col gap-2">
      <div class="flex items-center justify-between">
        <span class="font-mono text-xs text-zinc-500 uppercase tracking-widest">JSON Response</span>
        <button onclick="copyEl('try-response')" class="font-mono text-xs text-zinc-500 hover:text-cyan-400 px-2 py-1 rounded border border-zinc-800 hover:border-cyan-400/30 transition-colors">Copy</button>
      </div>
      <pre id="try-response" class="font-mono text-xs text-sky-300 bg-zinc-900 border border-zinc-800 rounded-xl p-4 overflow-auto max-h-96 leading-relaxed whitespace-pre-wrap">// Response will appear here</pre>
    </div>
    <div class="flex flex-col gap-2">
      <div class="flex items-center justify-between">
        <span class="font-mono text-xs text-zinc-500 uppercase tracking-widest">Summary</span>
        <button onclick="copyEl('ai-response')" class="font-mono text-xs text-zinc-500 hover:text-cyan-400 px-2 py-1 rounded border border-zinc-800 hover:border-cyan-400/30 transition-colors">Copy</button>
      </div>
      <pre id="ai-response" class="font-mono text-xs text-zinc-400 bg-zinc-900 border border-zinc-800 rounded-xl p-4 overflow-auto max-h-96 leading-relaxed whitespace-pre-wrap">// Summary will appear here</pre>
    </div>
  </div>
</div>

<!-- INFRA -->
<div class="max-w-5xl mx-auto px-6 pb-16">
  ${sectionLabel('Infrastructure')}
  <div class="grid grid-cols-2 sm:grid-cols-3 gap-3">
    ${infra.map(([icon, name, detail]) => `
    <div class="bg-zinc-900 border border-zinc-800 rounded-xl p-4 flex flex-col gap-2">
      <span class="text-2xl">${icon}</span>
      <span class="font-bold text-sm">${name}</span>
      <span class="font-mono text-xs text-zinc-500 leading-relaxed">${detail}</span>
    </div>`).join('')}
  </div>
</div>

<!-- FOOTER -->
<footer class="border-t border-zinc-800 max-w-5xl mx-auto px-6 py-8 flex justify-between items-center flex-wrap gap-4 text-zinc-500 text-sm mb-4">
  <span class="font-extrabold text-zinc-100">GSM<span class="text-cyan-400">API</span> · Edge</span>
  <span class="font-mono">Cloudflare Workers + D1 + TypeScript</span>
</footer>

<!-- TOAST -->
<div id="toast-ok"  class="fixed bottom-6 right-6 z-50 font-mono px-4 py-3 rounded-xl border text-sm pointer-events-none bg-zinc-900 border-emerald-500/40 text-emerald-400 opacity-0 transition-all duration-300" style="transform:translateY(1rem)"></div>
<div id="toast-err" class="fixed bottom-6 right-6 z-50 font-mono px-4 py-3 rounded-xl border text-sm pointer-events-none bg-zinc-900 border-red-500/40 text-red-400 opacity-0 transition-all duration-300" style="transform:translateY(1rem)"></div>

<script>
  function loadPreset(method, path) {
    document.getElementById('try-method').value = method;
    document.getElementById('try-path').value = path;
    document.getElementById('try').scrollIntoView({ behavior: 'smooth' });
    tryRequest();
  }

  function applyPreset(val) {
    if (!val) return;
    const [method, path] = val.split('|');
    document.getElementById('try-method').value = method;
    document.getElementById('try-path').value = path;
    tryRequest();
  }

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

  function copyEl(id) {
    navigator.clipboard.writeText(document.getElementById(id).textContent ?? '')
      .then(() => showToast('Copied!', true))
      .catch(() => showToast('Copy failed', false));
  }

  function summarize(data) {
    if (!data?.success || !data.data) return 'No data.';
    const d = data.data;
    if (Array.isArray(d)) {
      const rows = d.slice(0, 8).map(i => '• ' + (i.name ?? i.link)).join('\n');
      return rows + (d.length > 8 ? '\n… and ' + (d.length - 8) + ' more' : '');
    }
    if (d.phones) return summarize({ success: true, data: d.phones });
    const lines = [];
    if (d.modelName)  lines.push('Model    ' + d.modelName);
    if (d.price)      lines.push('Price    BDT ' + d.price.unofficial_price + ' unofficial · ' + d.price.official_price + ' official');
    if (d.variants)   lines.push('Storage  ' + d.variants.map(v => v.rom + '/' + v.ram).join(' · '));
    const hl = d.specifications?.hl ?? {};
    Object.entries(hl).slice(0, 6).forEach(([k, v]) => lines.push((k + '         ').slice(0, 9) + v));
    if (d.total   !== undefined) lines.push('Total: ' + d.total + '  Live: ' + d.live + '  Expired: ' + d.expired);
    if (d.deleted !== undefined) lines.push('Deleted: ' + d.deleted + ' expired rows');
    if (d.message)               lines.push(d.message);
    return lines.length ? lines.join('\n') : JSON.stringify(d, null, 2).slice(0, 400);
  }

  function setStatus(ok, text) {
    const okEl  = document.getElementById('try-status');
    const errEl = document.getElementById('try-status-err');
    if (ok) {
      okEl.textContent  = text;
      errEl.textContent = '';
      okEl.classList.remove('hidden');
      errEl.classList.add('hidden');
    } else {
      errEl.textContent = text;
      okEl.textContent  = '';
      errEl.classList.remove('hidden');
      okEl.classList.add('hidden');
    }
  }

  async function tryRequest() {
    const method  = document.getElementById('try-method').value;
    const pathVal = document.getElementById('try-path').value.trim() || '/api/phones';
    const respEl  = document.getElementById('try-response');
    const aiEl    = document.getElementById('ai-response');
    respEl.textContent = '// Loading…';
    aiEl.textContent   = '// Loading…';
    setStatus(true, '');
    try {
      const t0  = performance.now();
      const res = await fetch(window.location.origin + (pathVal.startsWith('/') ? pathVal : '/' + pathVal), { method });
      const ms  = (performance.now() - t0).toFixed(0);
      const data = await res.json();
      setStatus(res.ok, 'HTTP ' + res.status + ' · ' + ms + 'ms');
      respEl.textContent = JSON.stringify(data, null, 2);
      aiEl.textContent   = summarize(data);
    } catch (e) {
      setStatus(false, 'Network error: ' + (e instanceof Error ? e.message : String(e)));
      respEl.textContent = '// fetch failed';
      aiEl.textContent   = '// Error';
    }
  }

  async function cacheAction(type) {
    const resultEl = document.getElementById('cache-result');
    resultEl.textContent = 'Working…';
    try {
      const cfg = {
        prune: { url: '/api/cache/prune', method: 'POST'   },
        clear: { url: '/api/cache',       method: 'DELETE' },
        stats: { url: '/api/cache/stats', method: 'GET'    },
      }[type];
      const res  = await fetch(cfg.url, { method: cfg.method });
      const data = await res.json();
      let msg = '';
      if (type === 'prune') msg = 'Pruned ' + data.data.deleted + ' rows';
      else if (type === 'stats') msg = 'Total: ' + data.data.total + '  Live: ' + data.data.live + '  Expired: ' + data.data.expired;
      else msg = data.data.message ?? 'Done';
      resultEl.textContent = '✓ ' + msg;
      showToast(msg, true);
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      resultEl.textContent = '✗ ' + msg;
      showToast(msg, false);
    }
  }

  document.getElementById('try-path').addEventListener('keydown', e => {
    if (e.key === 'Enter') tryRequest();
  });
<\/script>
</body>
</html>`;
}