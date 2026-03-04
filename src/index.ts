// src/index.ts — Cloudflare Worker entry point

import { json, corsHeaders } from './lib/router';
import { parseHome, parseBrand, parsePhoneData, parseLatestDevices, parseInStoresNow } from './lib/scraping';
import { pruneExpiredCache } from './lib/cache';
import { logError } from './lib/logError';
import type { Env, ApiResponse } from './types';

export default {
  async fetch(request: Request, env: Env, _ctx: ExecutionContext): Promise<Response> {
    const url = new URL(request.url);

    // CORS preflight
    if (request.method === 'OPTIONS') return corsHeaders();

    // Dashboard UI at root
    if (url.pathname === '/' || url.pathname === '') {
      return new Response(getDashboardHTML(), {
        headers: { 'Content-Type': 'text/html; charset=utf-8' },
      });
    }

    try {
      // ── GET /api/phones ──────────────────────────────────────────────────
      if (url.pathname === '/api/phones' && request.method === 'GET') {
        const forceRefresh = url.searchParams.get('refresh') === 'true';
        const data = await parseHome(env, forceRefresh);
        return json<ApiResponse<typeof data>>({
          success: true,
          data,
          cached: !forceRefresh,
          timestamp: new Date().toISOString(),
        });
      }

      // ── GET /api/latest ──────────────────────────────────────────────────
      if (url.pathname === '/api/latest' && request.method === 'GET') {
        const forceRefresh = url.searchParams.get('refresh') === 'true';
        const data = await parseLatestDevices(env, forceRefresh);
        return json<ApiResponse<typeof data>>({
          success: true,
          data,
          cached: !forceRefresh,
          timestamp: new Date().toISOString(),
        });
      }

      // ── GET /api/instores ────────────────────────────────────────────────
      if (url.pathname === '/api/instores' && request.method === 'GET') {
        const forceRefresh = url.searchParams.get('refresh') === 'true';
        const data = await parseInStoresNow(env, forceRefresh);
        return json<ApiResponse<typeof data>>({
          success: true,
          data,
          cached: !forceRefresh,
          timestamp: new Date().toISOString(),
        });
      }

      const brandMatch = url.pathname.match(/^\/api\/brands\/([^/]+)$/);
      if (brandMatch && request.method === 'GET') {
        const forceRefresh = url.searchParams.get('refresh') === 'true';
        const pages = parseInt(url.searchParams.get('pages') || '1', 10);
        const brand = decodeURIComponent(brandMatch[1]);
        const data = await parseBrand(env, brand, forceRefresh, pages);
        return json<ApiResponse<typeof data>>({
          success: true,
          data,
          cached: !forceRefresh,
          timestamp: new Date().toISOString(),
        });
      }

      // ── GET /api/phones/:slug ────────────────────────────────────────────
      const phoneMatch = url.pathname.match(/^\/api\/phones\/([^/]+)$/);
      if (phoneMatch && request.method === 'GET') {
        const forceRefresh = url.searchParams.get('refresh') === 'true';
        const slug = decodeURIComponent(phoneMatch[1]);
        const data = await parsePhoneData(env, slug, forceRefresh);
        return json<ApiResponse<typeof data>>({
          success: true,
          data,
          cached: !forceRefresh,
          timestamp: new Date().toISOString(),
        });
      }

      // ── POST /api/cache/prune ────────────────────────────────────────────
      if (url.pathname === '/api/cache/prune' && request.method === 'POST') {
        const deleted = await pruneExpiredCache(env.DB);
        return json<ApiResponse<{ deleted: number }>>({
          success: true,
          data: { deleted },
          timestamp: new Date().toISOString(),
        });
      }

      // ── DELETE /api/cache ────────────────────────────────────────────────
      // Wipe ALL cache entries manually
      if (url.pathname === '/api/cache' && request.method === 'DELETE') {
        await env.DB.prepare('DELETE FROM cache').run();
        return json<ApiResponse<{ message: string }>>({
          success: true,
          data: { message: 'All cache cleared' },
          timestamp: new Date().toISOString(),
        });
      }

      // ── 404 ───────────────────────────────────────────────────────────────
      return json<ApiResponse>({
        success: false,
        error: `Route not found: ${url.pathname}`,
        timestamp: new Date().toISOString(),
      }, 404);

    } catch (err: any) {
      await logError(env.DB, 'Unhandled Worker error', err, { pathname: url.pathname });
      return json<ApiResponse>({
        success: false,
        error: err?.message ?? 'Internal server error',
        timestamp: new Date().toISOString(),
      }, 500);
    }
  },

  // Scheduled cron — prune expired cache daily
  async scheduled(_event: ScheduledController, env: Env, _ctx: ExecutionContext): Promise<void> {
    const deleted = await pruneExpiredCache(env.DB);
    console.log(`[scheduled] Pruned ${deleted} expired cache entries`);
  },
} satisfies ExportedHandler<Env>;

// ---------------------------------------------------------------------------
// Dashboard HTML
// ---------------------------------------------------------------------------

function getDashboardHTML(): string {
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8"/>
<meta name="viewport" content="width=device-width,initial-scale=1"/>
<title>GSM-API — Dashboard</title>
<link rel="preconnect" href="https://fonts.googleapis.com"/>
<link href="https://fonts.googleapis.com/css2?family=Syne:wght@400;600;700;800&family=JetBrains+Mono:wght@400;500&display=swap" rel="stylesheet"/>
<style>
  *, *::before, *::after { box-sizing: border-box; margin: 0; padding: 0; }
  :root {
    --bg: #080c10;
    --surface: #0e141c;
    --surface2: #141d28;
    --border: #1e2d3d;
    --accent: #00e5ff;
    --accent2: #ff6b35;
    --text: #e2eaf4;
    --muted: #5a7080;
    --success: #22c55e;
    --error: #ef4444;
  }
  html { scroll-behavior: smooth; }
  body {
    font-family: 'Syne', sans-serif;
    background: var(--bg);
    color: var(--text);
    min-height: 100vh;
    overflow-x: hidden;
  }
  body::before {
    content: '';
    position: fixed;
    inset: 0;
    background-image:
      linear-gradient(var(--border) 1px, transparent 1px),
      linear-gradient(90deg, var(--border) 1px, transparent 1px);
    background-size: 48px 48px;
    opacity: 0.4;
    pointer-events: none;
    z-index: 0;
  }
  body::after {
    content: '';
    position: fixed;
    top: -200px; left: -200px;
    width: 600px; height: 600px;
    background: radial-gradient(circle, rgba(0,229,255,0.06) 0%, transparent 70%);
    pointer-events: none;
    z-index: 0;
    animation: orb 12s ease-in-out infinite alternate;
  }
  @keyframes orb { to { transform: translate(60vw, 80vh); } }
  .container { position: relative; z-index: 1; max-width: 1100px; margin: 0 auto; padding: 0 24px; }
  header { padding: 72px 0 48px; }
  .badge {
    display: inline-flex; align-items: center; gap: 8px;
    background: rgba(0,229,255,0.08); border: 1px solid rgba(0,229,255,0.25);
    border-radius: 999px; padding: 6px 16px;
    font-size: 12px; font-family: 'JetBrains Mono', monospace;
    color: var(--accent); letter-spacing: 0.08em; text-transform: uppercase; margin-bottom: 24px;
  }
  .badge::before {
    content: ''; width: 7px; height: 7px; border-radius: 50%;
    background: var(--accent); box-shadow: 0 0 8px var(--accent);
    animation: pulse 2s infinite;
  }
  @keyframes pulse { 0%,100% { opacity: 1; } 50% { opacity: 0.4; } }
  h1 { font-size: clamp(2.5rem, 6vw, 4.5rem); font-weight: 800; line-height: 1; letter-spacing: -0.03em; margin-bottom: 16px; }
  h1 span.hi { color: var(--accent); }
  h1 span.lo { color: var(--muted); }
  .subtitle { color: var(--muted); font-size: 1.05rem; max-width: 540px; line-height: 1.6; margin-bottom: 40px; }
  .header-actions { display: flex; gap: 12px; flex-wrap: wrap; }
  .btn {
    display: inline-flex; align-items: center; gap: 8px;
    padding: 11px 24px; border-radius: 8px;
    font-family: 'Syne', sans-serif; font-weight: 600; font-size: 0.9rem;
    cursor: pointer; border: none; transition: all 0.2s; text-decoration: none;
  }
  .btn-primary { background: var(--accent); color: var(--bg); }
  .btn-primary:hover { background: #33eaff; transform: translateY(-1px); box-shadow: 0 8px 24px rgba(0,229,255,0.25); }
  .btn-ghost { background: transparent; color: var(--text); border: 1px solid var(--border); }
  .btn-ghost:hover { border-color: var(--accent); color: var(--accent); }
  .btn-danger { background: rgba(239,68,68,0.12); color: var(--error); border: 1px solid rgba(239,68,68,0.25); }
  .btn-danger:hover { background: rgba(239,68,68,0.2); }
  .stats { display: grid; grid-template-columns: repeat(auto-fit, minmax(150px, 1fr)); gap: 16px; margin: 48px 0; }
  .stat-card {
    background: var(--surface); border: 1px solid var(--border);
    border-radius: 12px; padding: 20px; position: relative; overflow: hidden;
    animation: fadeUp 0.5s both;
  }
  @keyframes fadeUp { from { opacity: 0; transform: translateY(20px); } to { opacity: 1; transform: translateY(0); } }
  .stat-value { font-size: 2rem; font-weight: 800; color: var(--accent); line-height: 1; margin-bottom: 6px; }
  .stat-label { color: var(--muted); font-size: 0.8rem; text-transform: uppercase; letter-spacing: 0.08em; font-family: 'JetBrains Mono', monospace; }
  .section-title {
    font-size: 0.75rem; text-transform: uppercase; letter-spacing: 0.14em;
    color: var(--muted); font-family: 'JetBrains Mono', monospace;
    margin-bottom: 20px; display: flex; align-items: center; gap: 12px;
  }
  .section-title::after { content: ''; flex: 1; height: 1px; background: var(--border); }
  .endpoints { margin-bottom: 56px; }
  .endpoint-grid { display: grid; gap: 12px; }
  .endpoint-card {
    background: var(--surface); border: 1px solid var(--border);
    border-radius: 12px; overflow: hidden;
    transition: border-color 0.2s, box-shadow 0.2s; cursor: pointer;
  }
  .endpoint-card:hover { border-color: rgba(0,229,255,0.35); }
  .endpoint-card.open { border-color: rgba(0,229,255,0.35); }
  .endpoint-head { display: flex; align-items: center; gap: 16px; padding: 18px 20px; flex-wrap: wrap; }
  .method-badge {
    font-family: 'JetBrains Mono', monospace; font-size: 0.72rem; font-weight: 500;
    padding: 4px 10px; border-radius: 6px; flex-shrink: 0; letter-spacing: 0.05em;
  }
  .method-get { background: rgba(34,197,94,0.12); color: var(--success); border: 1px solid rgba(34,197,94,0.25); }
  .method-post { background: rgba(124,58,237,0.12); color: #a78bfa; border: 1px solid rgba(124,58,237,0.25); }
  .method-delete { background: rgba(239,68,68,0.12); color: var(--error); border: 1px solid rgba(239,68,68,0.25); }
  .endpoint-path { font-family: 'JetBrains Mono', monospace; font-size: 0.9rem; color: var(--text); flex: 1; }
  .endpoint-path .param { color: var(--accent2); }
  .endpoint-desc { color: var(--muted); font-size: 0.85rem; }
  .endpoint-detail { border-top: 1px solid var(--border); padding: 16px 20px; background: rgba(0,0,0,0.2); display: none; }
  .endpoint-card.open .endpoint-detail { display: block; }
  pre {
    font-family: 'JetBrains Mono', monospace; font-size: 0.8rem; color: #8ecae6;
    background: rgba(0,0,0,0.35); border: 1px solid var(--border); border-radius: 8px;
    padding: 14px 16px; overflow-x: auto; line-height: 1.7; white-space: pre-wrap; word-break: break-word;
  }
  .detail-label { font-size: 0.72rem; text-transform: uppercase; letter-spacing: 0.1em; color: var(--muted); font-family: 'JetBrains Mono', monospace; margin-bottom: 8px; }
  .try-section { background: var(--surface); border: 1px solid var(--border); border-radius: 16px; padding: 32px; margin-bottom: 56px; }
  .try-title { font-size: 1.3rem; font-weight: 700; margin-bottom: 4px; }
  .try-subtitle { color: var(--muted); font-size: 0.9rem; margin-bottom: 24px; }
  .try-row { display: flex; gap: 10px; flex-wrap: wrap; margin-bottom: 16px; }
  .try-input {
    flex: 1; min-width: 240px; background: rgba(0,0,0,0.4);
    border: 1px solid var(--border); border-radius: 8px; padding: 11px 16px;
    font-family: 'JetBrains Mono', monospace; font-size: 0.85rem; color: var(--text); outline: none; transition: border-color 0.2s;
  }
  .try-input:focus { border-color: var(--accent); }
  .try-input::placeholder { color: var(--muted); }
  .try-select {
    background: rgba(0,0,0,0.4); border: 1px solid var(--border); border-radius: 8px;
    padding: 11px 16px; font-family: 'JetBrains Mono', monospace; font-size: 0.85rem; color: var(--text); outline: none; cursor: pointer;
  }
  .try-select option { background: var(--surface2); }
  #try-response { min-height: 160px; max-height: 400px; overflow-y: auto; transition: opacity 0.2s; }
  .loading { opacity: 0.5; }
  .status-ok { color: var(--success); }
  .status-err { color: var(--error); }
  .try-output-container { display: grid; grid-template-columns: 1fr 1fr; gap: 16px; margin-top: 16px; }
  @media (max-width: 800px) { .try-output-container { grid-template-columns: 1fr; } }
  .output-box { position: relative; }
  .copy-btn {
    position: absolute; top: 8px; right: 8px;
    background: rgba(255,255,255,0.05); border: 1px solid var(--border);
    color: var(--muted); padding: 4px 8px; border-radius: 4px; font-size: 0.65rem;
    cursor: pointer; z-index: 10; transition: all 0.2s;
  }
  .copy-btn:hover { background: var(--accent); color: var(--bg); border-color: var(--accent); }
  .cache-actions { display: flex; gap: 10px; flex-wrap: wrap; margin-bottom: 32px; }
  .infra-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(220px, 1fr)); gap: 16px; margin-bottom: 56px; }
  .infra-card { background: var(--surface); border: 1px solid var(--border); border-radius: 12px; padding: 22px; display: flex; flex-direction: column; gap: 8px; }
  .infra-icon { font-size: 1.6rem; margin-bottom: 4px; }
  .infra-name { font-weight: 700; font-size: 0.95rem; }
  .infra-detail { color: var(--muted); font-size: 0.82rem; line-height: 1.5; font-family: 'JetBrains Mono', monospace; }
  footer { border-top: 1px solid var(--border); padding: 32px 0; color: var(--muted); font-size: 0.82rem; display: flex; justify-content: space-between; align-items: center; flex-wrap: wrap; gap: 16px; margin-bottom: 24px; }
  .footer-brand { font-weight: 700; color: var(--text); }
  .footer-brand span { color: var(--accent); }
  ::-webkit-scrollbar { width: 6px; height: 6px; }
  ::-webkit-scrollbar-track { background: var(--surface); }
  ::-webkit-scrollbar-thumb { background: var(--border); border-radius: 3px; }
  ::-webkit-scrollbar-thumb:hover { background: var(--accent); }
  .toast {
    position: fixed; bottom: 24px; right: 24px;
    background: var(--surface2); border: 1px solid var(--border);
    border-radius: 10px; padding: 12px 20px;
    font-family: 'JetBrains Mono', monospace; font-size: 0.82rem;
    color: var(--text); z-index: 100;
    transform: translateY(80px); opacity: 0;
    transition: all 0.3s; pointer-events: none;
  }
  .toast.show { transform: translateY(0); opacity: 1; }
  .toast.ok { border-color: rgba(34,197,94,0.4); color: var(--success); }
  .toast.err { border-color: rgba(239,68,68,0.4); color: var(--error); }
</style>
</head>
<body>
<div class="toast" id="toast"></div>
<div class="container">

  <header>
    <div class="badge">Live · Cloudflare Workers + D1</div>
    <h1>GSM<br/><span class="hi">API</span> <span class="lo">v2</span></h1>
    <p class="subtitle">High-performance phone data API. D1 caching, auto BDT price conversion, memory variant parsing — deployed globally at the edge.</p>
    <div class="header-actions">
      <a href="#try" class="btn btn-primary">▶ Try it live</a>
      <a href="#endpoints" class="btn btn-ghost">Endpoints ↓</a>
    </div>
  </header>

  <div class="stats">
    <div class="stat-card" style="animation-delay:0.05s"><div class="stat-value">6</div><div class="stat-label">Endpoints</div></div>
    <div class="stat-card" style="animation-delay:0.1s"><div class="stat-value">6h/72h</div><div class="stat-label">Cache TTL</div></div>
    <div class="stat-card" style="animation-delay:0.15s"><div class="stat-value">D1</div><div class="stat-label">Database</div></div>
    <div class="stat-card" style="animation-delay:0.2s"><div class="stat-value">~10ms</div><div class="stat-label">Cache Hit</div></div>
    <div class="stat-card" style="animation-delay:0.25s"><div class="stat-value">BDT</div><div class="stat-label">Price Output</div></div>
  </div>

  <section style="margin-bottom:40px">
    <div class="section-title">Cache Controls</div>
    <div class="cache-actions">
      <button class="btn btn-ghost" onclick="cacheAction('prune')">🧹 Prune Expired</button>
      <button class="btn btn-danger" onclick="cacheAction('clear')">🗑 Clear All Cache</button>
    </div>
    <div id="cache-result" style="color:var(--muted);font-family:'JetBrains Mono',monospace;font-size:0.82rem;"></div>
  </section>

  <section id="endpoints" class="endpoints">
    <div class="section-title">API Reference</div>
    <div class="endpoint-grid">

      <div class="endpoint-card" onclick="toggleCard(this)">
        <div class="endpoint-head">
          <span class="method-badge method-get">GET</span>
          <code class="endpoint-path">/api/phones</code>
          <span class="endpoint-desc">All brands list · supports ?refresh=true</span>
        </div>
        <div class="endpoint-detail">
          <div class="detail-label">Response</div>
          <pre>{ "success": true, "data": [{ "link": "samsung-phones-9", "img": "", "name": "Samsung" }, ...], "cached": true, "timestamp": "..." }</pre>
          <br/><div class="detail-label">Force fresh scrape</div>
          <pre>GET /api/phones?refresh=true</pre>
        </div>
      </div>

      <div class="endpoint-card" onclick="toggleCard(this)">
        <div class="endpoint-head">
          <span class="method-badge method-get">GET</span>
          <code class="endpoint-path">/api/latest</code>
          <span class="endpoint-desc">Latest devices sidebar · supports ?refresh=true</span>
        </div>
        <div class="endpoint-detail">
          <div class="detail-label">Response</div>
          <pre>{ "success": true, "data": [{ "link": "vivo_x300_fe_5g-14491", "img": "https://fdn2.gsmarena.com/...", "name": "vivo X300 FE" }, ...] }</pre>
        </div>
      </div>

      <div class="endpoint-card" onclick="toggleCard(this)">
        <div class="endpoint-head">
          <span class="method-badge method-get">GET</span>
          <code class="endpoint-path">/api/instores</code>
          <span class="endpoint-desc">In stores now sidebar · supports ?refresh=true</span>
        </div>
        <div class="endpoint-detail">
          <div class="detail-label">Response</div>
          <pre>{ "success": true, "data": [{ "link": "vivo_v70_5g-14505", "img": "https://fdn2.gsmarena.com/...", "name": "vivo V70" }, ...] }</pre>
        </div>
      </div>

      <div class="endpoint-card" onclick="toggleCard(this)">
        <div class="endpoint-head">
          <span class="method-badge method-get">GET</span>
          <code class="endpoint-path">/api/brands/<span class="param">:brand</span></code>
          <span class="endpoint-desc">Phones for a brand · supports ?refresh=true</span>
        </div>
        <div class="endpoint-detail">
          <div class="detail-label">Example · /api/brands/samsung</div>
          <pre>{ "success": true, "data": [{ "link": "samsung_galaxy_s25-12765", "img": "https://...", "name": "Samsung Galaxy S25" }, ...] }</pre>
          <br/><div class="detail-label">Brand slugs</div>
          <pre>samsung · apple · xiaomi · oneplus · google · oppo · vivo · realme · huawei · nokia · rumored</pre>
        </div>
      </div>

      <div class="endpoint-card" onclick="toggleCard(this)">
        <div class="endpoint-head">
          <span class="method-badge method-get">GET</span>
          <code class="endpoint-path">/api/phones/<span class="param">:slug</span></code>
          <span class="endpoint-desc">Full specs + price · supports ?refresh=true</span>
        </div>
        <div class="endpoint-detail">
          <div class="detail-label">Example · /api/phones/samsung_galaxy_s25-12765</div>
          <pre>{
  "success": true,
  "data": {
    "modelName": "Samsung Galaxy S25",
    "slug": "samsung-galaxy-s25",
    "imageUrl": "https://fdn2.gsmarena.com/...",
    "price": { "unofficial_price": 98100, "official_price": 127530 },
    "variants": [{ "rom": "128GB", "ram": "12GB" }],
    "specifications": { "hl": { "displaysize": "6.2\"", ... }, ... }
  }
}</pre>
        </div>
      </div>

      <div class="endpoint-card" onclick="toggleCard(this)">
        <div class="endpoint-head">
          <span class="method-badge method-post">POST</span>
          <code class="endpoint-path">/api/cache/prune</code>
          <span class="endpoint-desc">Delete expired cache rows</span>
        </div>
        <div class="endpoint-detail">
          <pre>{ "success": true, "data": { "deleted": 14 }, "timestamp": "..." }</pre>
        </div>
      </div>

      <div class="endpoint-card" onclick="toggleCard(this)">
        <div class="endpoint-head">
          <span class="method-badge method-delete">DELETE</span>
          <code class="endpoint-path">/api/cache</code>
          <span class="endpoint-desc">Wipe ALL cache entries</span>
        </div>
        <div class="endpoint-detail">
          <pre>{ "success": true, "data": { "message": "All cache cleared" }, "timestamp": "..." }</pre>
        </div>
      </div>

    </div>
  </section>

  <section id="try" class="try-section">
    <div class="try-title">Try it live</div>
    <div class="try-subtitle">Pick an endpoint or type a custom path — make a real request to this Worker</div>
    <div class="try-row" style="margin-bottom:8px">
      <select class="try-select" id="try-preset" onchange="applyPreset(this.value)" style="flex:none;min-width:220px">
        <option value="">Quick-select endpoint…</option>
        <option value="GET|/api/phones">GET /api/phones</option>
        <option value="GET|/api/latest">GET /api/latest</option>
        <option value="GET|/api/instores">GET /api/instores</option>
        <option value="GET|/api/brands/samsung-phones-9">GET /api/brands/samsung-phones-9</option>
        <option value="GET|/api/brands/apple-phones-48">GET /api/brands/apple-phones-48</option>
        <option value="GET|/api/brands/xiaomi-phones-80">GET /api/brands/xiaomi-phones-80</option>
        <option value="GET|/api/phones/samsung_galaxy_s25-13610">GET /api/phones/:slug</option>
        <option value="POST|/api/cache/prune">POST /api/cache/prune</option>
        <option value="DELETE|/api/cache">DELETE /api/cache</option>
      </select>
    </div>
    <div class="try-row">
      <select class="try-select" id="try-method">
        <option value="GET">GET</option>
        <option value="POST">POST</option>
        <option value="DELETE">DELETE</option>
      </select>
      <input class="try-input" id="try-path" placeholder="/api/phones" value="/api/phones"/>
      <button class="btn btn-primary" onclick="tryRequest()">Send →</button>
    </div>
    <div class="detail-label" style="margin-bottom:8px; display:flex; justify-content:space-between">
      <span id="try-status"></span>
    </div>
    <div class="try-output-container">
      <div class="output-box">
        <div class="detail-label">JSON Response</div>
        <button class="copy-btn" onclick="copyContent('try-response')">Copy</button>
        <pre id="try-response">// Response will appear here</pre>
      </div>
      <div class="output-box">
        <div class="detail-label">AI Content (Markdown)</div>
        <button class="copy-btn" onclick="copyContent('ai-response')">Copy</button>
        <pre id="ai-response" style="color:#d4d4d4">// AI-friendly summary here</pre>
      </div>
    </div>
  </section>

  <section>
    <div class="section-title">Infrastructure</div>
    <div class="infra-grid">
      <div class="infra-card"><div class="infra-icon">⚡</div><div class="infra-name">Cloudflare Workers</div><div class="infra-detail">Edge runtime · zero cold starts · 200+ PoPs worldwide</div></div>
      <div class="infra-card"><div class="infra-icon">🗄</div><div class="infra-name">D1 Database</div><div class="infra-detail">SQLite at the edge · 6h/72h hybrid TTL · upsert on refresh</div></div>
      <div class="infra-card"><div class="infra-icon">🔍</div><div class="infra-name">Cheerio Parser</div><div class="infra-detail">Bundled with Wrangler · specs, price, variants, highlights</div></div>
      <div class="infra-card"><div class="infra-icon">💱</div><div class="infra-name">Price Engine</div><div class="infra-detail">EUR → BDT · configurable rate & markup via env vars</div></div>
      <div class="infra-card"><div class="infra-icon">🔄</div><div class="infra-name">Force Refresh</div><div class="infra-detail">?refresh=true bypasses + overwrites cache on any endpoint</div></div>
      <div class="infra-card"><div class="infra-icon">🕐</div><div class="infra-name">Scheduled Pruning</div><div class="infra-detail">Cron trigger auto-expires stale D1 rows daily</div></div>
    </div>
  </section>

  <footer>
    <div class="footer-brand"><span>GSM</span>-API · Edge Edition</div>
    <div>Built by <strong>Huno</strong> · Cloudflare Workers + D1 + TypeScript</div>
  </footer>
</div>

<script>
  function toggleCard(el) { el.classList.toggle('open'); }

  function applyPreset(val) {
    if (!val) return;
    const [method, path] = val.split('|');
    document.getElementById('try-method').value = method;
    document.getElementById('try-path').value = path;
    document.getElementById('try-preset').value = val;
    tryRequest();
  }

  function showToast(msg, type = 'ok') {
    const t = document.getElementById('toast');
    t.textContent = msg;
    t.className = 'toast show ' + type;
    setTimeout(() => t.className = 'toast', 3000);
  }

  function copyContent(id) {
    const el = document.getElementById(id);
    navigator.clipboard.writeText(el.textContent).then(() => showToast('Copied to clipboard!', 'ok'));
  }

  function formatForAI(data) {
    if (!data || !data.success || !data.data) return 'No data to summarize.';
    const d = data.data;
    if (Array.isArray(d)) {
      return '### List Summary (' + d.length + ' items)\n' + d.map(i => '- **' + i.name + '**: ' + i.link).join('\n');
    }
    let md = '## ' + (d.modelName || 'Device Details') + '\n';
    if (d.price) md += '- **Price**: Official: BDT ' + d.price.official_price + ' | Unofficial: BDT ' + d.price.unofficial_price + '\n';
    if (d.variants) md += '- **Variants**: ' + d.variants.map(v => v.rom + '/' + v.ram).join(', ') + '\n';
    if (d.specifications) {
      md += '\n### Key Specs\n';
      const hl = d.specifications.hl || {};
      for (const key in hl) {
        md += '- **' + key + '**: ' + hl[key] + '\n';
      }
    }
    md += '\n*Source: ' + (d.source || 'GSMArena') + '*';
    return md;
  }

  async function tryRequest() {
    const method = document.getElementById('try-method').value;
    const path = document.getElementById('try-path').value.trim() || '/api/phones';
    const responseEl = document.getElementById('try-response');
    const aiEl = document.getElementById('ai-response');
    const statusEl = document.getElementById('try-status');
    responseEl.classList.add('loading');
    aiEl.classList.add('loading');
    responseEl.textContent = '// Loading…';
    aiEl.textContent = '// Generating summary…';
    statusEl.textContent = '';
    const url = window.location.origin + (path.startsWith('/') ? path : '/' + path);
    try {
      const start = performance.now();
      const res = await fetch(url, { method });
      const elapsed = (performance.now() - start).toFixed(0);
      const data = await res.json();
      statusEl.innerHTML = '<span class="' + (res.ok ? 'status-ok' : 'status-err') + '">HTTP ' + res.status + '</span> · ' + elapsed + 'ms';
      responseEl.textContent = JSON.stringify(data, null, 2);
      aiEl.textContent = formatForAI(data);
    } catch (e) {
      statusEl.innerHTML = '<span class="status-err">Network Error</span>';
      responseEl.textContent = '// ' + (e.message || 'Unknown error');
      aiEl.textContent = '// Error occurred';
    } finally {
      responseEl.classList.remove('loading');
      aiEl.classList.remove('loading');
    }
  }

  async function cacheAction(type) {
    const resultEl = document.getElementById('cache-result');
    resultEl.textContent = 'Working…';
    try {
      const res = await fetch(
        type === 'prune' ? '/api/cache/prune' : '/api/cache',
        { method: type === 'prune' ? 'POST' : 'DELETE' }
      );
      const data = await res.json();
      const msg = type === 'prune'
        ? 'Pruned ' + data.data.deleted + ' expired entries'
        : data.data.message;
      resultEl.textContent = '✓ ' + msg;
      showToast(msg, 'ok');
    } catch (e) {
      resultEl.textContent = '✗ ' + e.message;
      showToast(e.message, 'err');
    }
  }

  document.getElementById('try-path').addEventListener('keydown', e => {
    if (e.key === 'Enter') tryRequest();
  });
</script>
</body>
</html>`;
}