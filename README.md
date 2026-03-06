# GSM-API v2

A high-performance, edge-optimized API for GSMarena data, built on Cloudflare Workers and D1 Database.

## Features

- **Edge Scraping**: Powered by `cheerio` for fast, efficient HTML parsing at the edge.
- **Global Caching**: Uses Cloudflare D1 (SQLite) with a hybrid TTL system (6h for lists, 72h for specs).
- **Price Engine**: Automated EUR → BDT conversion with configurable exchange rates and markups.
- **Modern Dashboard**: Built-in Tailwind-powered UI for API testing, monitoring, and cache management.
- **Automated Maintenance**: Scheduled Cron Triggers for daily pruning of expired cache entries.

## API Endpoints

### Data Endpoints
- `GET /api/phones`: List all available brands.
- `GET /api/latest`: Fetch the latest device releases.
- `GET /api/instores`: Fetch devices currently available in stores.
- `GET /api/brands/:slug`: Fetch devices for a specific brand (supports `?pages=1-3`).
- `GET /api/rumored`: Fetch rumored devices (supports `?pages=1-3`).
- `GET /api/phones/:slug`: Fetch detailed specifications and pricing for a specific model.

### Utility Endpoints
- `GET /api/cache/stats`: View cache row counts (total, live, expired).
- `POST /api/cache/prune?key=ADMIN_KEY`: Manually delete expired cache rows.
- `DELETE /api/cache?key=ADMIN_KEY`: Wipe all cache entries.

*Note: All endpoints support `?refresh=true` to bypass and overwrite the cache.*

## Tech Stack

- **Runtime**: [Cloudflare Workers](https://workers.cloudflare.com/) (Service Workers mode)
- **Database**: [Cloudflare D1](https://developers.cloudflare.com/d1/)
- **Parsing**: [Cheerio](https://cheerio.js.org/)
- **UI Styling**: [Tailwind CSS v4](https://tailwindcss.com/)
- **Language**: [TypeScript](https://www.typescript.org/)

## Getting Started

### Prerequisites
- [pnpm](https://pnpm.io/)
- [Wrangler](https://developers.cloudflare.com/workers/wrangler/install-and-update/)

### Installation
```bash
pnpm install
```

### Database Setup
1. Create a D1 database:
   ```bash
   pnpm db:create
   ```
2. Update `wrangler.toml` with the generated `database_id`.
3. Run migrations (local/remote):
   ```bash
   pnpm db:migrate
   # or
   pnpm db:migrate:remote
   ```

### Development
```bash
pnpm dev
```

### Deployment
```bash
pnpm deploy
```

## Environment Variables
Configured in `wrangler.toml`:
- `EXCHANGE_RATE`: EUR to BDT rate (e.g., `110`).
- `PRICE_MARKUP`: Markup percentage for official price (e.g., `0.3`).
- `CACHE_TTL_SECONDS`: Default cache expiration.
- `ADMIN_KEY`: Secret key for administrative endpoints.

## License
MIT
