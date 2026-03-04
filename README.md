# GSMarena API — Cloudflare Workers Edition

High-performance phone data API built on **Cloudflare Workers + D1 + TypeScript**.  
Original scraping logic by **Huno** — ported from Next.js filesystem cache to edge-native D1.

---

## Stack

| Layer | Tech |
|---|---|
| Runtime | Cloudflare Workers (nodejs_compat) |
| Database | Cloudflare D1 (SQLite at the edge) |
| Parser | Cheerio (bundled via Wrangler) |
| Language | TypeScript |
| Deploy | Wrangler CLI |

---

## Quick Start

### 1. Install dependencies

```bash
npm install
```

### 2. Create your D1 database

```bash
npm run db:create
```

Copy the `database_id` printed and paste it into `wrangler.toml`.

### 3. Apply schema

```bash
# Local dev
npm run db:migrate

# Remote (production)
npm run db:migrate:remote
```

### 4. Run locally

```bash
npm run dev
```

### 5. Deploy

```bash
npm run deploy
```

---

## API Endpoints

| Method | Path | Description |
|---|---|---|
| `GET` | `/` | Dashboard UI |
| `GET` | `/api/phones` | Featured phones (GSMarena home) |
| `GET` | `/api/brands/:brand` | All phones for a brand slug |
| `GET` | `/api/phones/:slug` | Full specs + price for a phone |
| `POST` | `/api/cache/prune` | Manually remove expired cache rows |

### Brand slug examples
`samsung`, `apple`, `xiaomi`, `oneplus`, `google`, `oppo`, `vivo`, `realme`, `rumored`

### Response shape

```json
{
  "success": true,
  "data": { ... },
  "timestamp": "2024-03-01T12:00:00.000Z"
}
```

---

## Environment Variables (wrangler.toml)

| Variable | Default | Description |
|---|---|---|
| `SCRAPER_BASE_URL` | `http://38.242.134.156:3002/api/gsmarena` | Internal scraper proxy |
| `EXCHANGE_RATE` | `110` | EUR → BDT conversion rate |
| `PRICE_MARKUP` | `0.3` | Official price markup (30%) |
| `CACHE_TTL_SECONDS` | `259200` | 72 hours |

---

## Architecture

```
Request
  └─ Cloudflare Worker (src/index.ts)
       ├─ D1 Cache lookup (src/lib/cache.ts)
       │    └─ HIT → return JSON immediately (~10ms)
       │    └─ MISS → scrape → parse → store → return
       ├─ Scraper proxy (src/lib/scraping.ts)
       │    └─ Internal API at SCRAPER_BASE_URL
       │    └─ Cheerio parse → structured JSON
       └─ Error logging → D1 error_log table
```

### Scheduled Cron

Add to `wrangler.toml` to enable automatic cache pruning:

```toml
[triggers]
crons = ["0 3 * * *"]  # 3 AM UTC daily
```

---

## D1 Schema

```sql
CREATE TABLE cache (
  key        TEXT PRIMARY KEY,
  data       TEXT NOT NULL,
  created_at INTEGER NOT NULL DEFAULT (unixepoch()),
  expires_at INTEGER NOT NULL
);

CREATE TABLE error_log (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  message    TEXT NOT NULL,
  context    TEXT,
  stack      TEXT,
  created_at INTEGER NOT NULL DEFAULT (unixepoch())
);
```
