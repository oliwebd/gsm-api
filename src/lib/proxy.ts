// src/lib/proxy.ts
// scrape.do proxy rotation — picks one API key randomly on every call.
// Each key is a separate scrape.do account, so they rotate independently.
//
// scrape.do usage:
//   GET https://api.scrape.do?token=TOKEN&url=ENCODED_TARGET_URL
//   Returns the rendered HTML of the target page directly.

const SCRAPE_DO_KEYS = [
  'bcd88c48564a4fd3b158936ed268a64b7d6602b2756',
  '15f9359159ad41caa5c5bddcb2937f52c279e994405',
  'a433a06d36a84fbeb975f765b768d3dded0ee669540',
] as const;

const REQUEST_TIMEOUT = 15_000;

// Pick one key at random on every invocation
function randomKey(): string {
  return SCRAPE_DO_KEYS[Math.floor(Math.random() * SCRAPE_DO_KEYS.length)];
}

// Build the scrape.do request URL
function buildScrapeDoUrl(targetUrl: string, token: string): string {
  const params = new URLSearchParams({
    token,
    url: targetUrl,
    render: 'false',   // HTML only, no JS rendering needed for GSMarena
    super: 'false',    // standard tier
  });
  return `https://api.scrape.do?${params.toString()}`;
}

// ---------------------------------------------------------------------------
// Main export — fetch via scrape.do with one random key
// Falls back through all 7 keys before giving up.
// ---------------------------------------------------------------------------

export const fetchWithProxyRotation = async (
  targetUrl: string,
  _proxyUser: string,  // kept for signature compat, not used with scrape.do
  _proxyPass: string,
  headers: Record<string, string> = {}
): Promise<Response> => {
  // Shuffle keys so each call tries in a different order
  const keys = [...SCRAPE_DO_KEYS].sort(() => Math.random() - 0.5);

  let lastError: Error = new Error('No keys available');

  for (const token of keys) {
    const scrapeUrl = buildScrapeDoUrl(targetUrl, token);
    const controller = new AbortController();
    const timeoutId  = setTimeout(() => controller.abort(), REQUEST_TIMEOUT);

    try {
      console.log(`[proxy] scrape.do → ${targetUrl} (key …${token.slice(-6)})`);

      const response = await fetch(scrapeUrl, {
        method: 'GET',
        signal: controller.signal,
        headers: {
          // Pass through UA so scrape.do forwards it
          'User-Agent': headers['User-Agent'] ?? 'Mozilla/5.0',
        },
      });

      clearTimeout(timeoutId);

      if (response.ok) {
        console.log(`[proxy] ✅ scrape.do success (key …${token.slice(-6)}) → HTTP ${response.status}`);
        return response;
      }

      // 429 = rate limit on this key, try next
      if (response.status === 429) {
        console.warn(`[proxy] ⚠️  key …${token.slice(-6)} rate-limited (429), trying next`);
        lastError = new Error(`scrape.do 429 on key …${token.slice(-6)}`);
        continue;
      }

      // Any other non-ok status — try next key
      lastError = new Error(`scrape.do HTTP ${response.status} on key …${token.slice(-6)}`);
      console.warn(`[proxy] ⚠️  ${lastError.message}, trying next key`);

    } catch (err: any) {
      clearTimeout(timeoutId);
      lastError = err instanceof Error ? err : new Error(String(err));
      console.warn(`[proxy] ⚠️  key …${token.slice(-6)} failed: ${lastError.message}`);
    }
  }

  // All 4 keys failed
  throw new Error(`[proxy] All scrape.do keys exhausted. Last error: ${lastError.message}`);
};