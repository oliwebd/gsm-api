// src/lib/scraping.ts
import * as cheerio from 'cheerio';
import { getFromCache, setInCache } from './cache';
import { logError } from './logError';
import { fetchWithProxyRotation } from './proxy';
import type { Env, PhoneData, PhoneDetails, PriceInfo, MemoryVariant } from '../types';

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

const REQUEST_TIMEOUT = 10_000;

const TTL_LIST          = 6  * 60 * 60;      // 6 hours
const TTL_PHONE_DEFAULT = 72 * 60 * 60;      // 72 hours
const TTL_PHONE_WEEK    = 7  * 24 * 60 * 60; // 1 week
const TTL_PHONE_3MONTHS = 90 * 24 * 60 * 60; // 90 days

const USER_AGENTS = [
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/122.0.0.0 Safari/537.36',
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 Version/17.2 Safari/605.1.15',
  'Mozilla/5.0 (X11; Linux x86_64; rv:123.0) Gecko/20100101 Firefox/123.0',
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:122.0) Gecko/20100101 Firefox/122.0',
  'Mozilla/5.0 (iPhone; CPU iPhone OS 17_2 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148 Safari/604.1',
];

// ---------------------------------------------------------------------------
// Core fetch — proxy rotation with direct fallback
// ---------------------------------------------------------------------------

const getScrapedContent = async (env: Env, urlSegment: string): Promise<string> => {
  const modifiedSegment = urlSegment ? urlSegment.replace(/\+/g, '_plus') : '';
  const targetUrl = modifiedSegment
    ? `https://www.gsmarena.com/${modifiedSegment}`
    : `https://www.gsmarena.com/`;

  const ua = USER_AGENTS[Math.floor(Math.random() * USER_AGENTS.length)];

  const headers: Record<string, string> = {
    'User-Agent': ua,
    'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
    'Accept-Language': 'en-US,en;q=0.5',
    'Accept-Encoding': 'gzip, deflate, br',
    'Referer': 'https://www.google.com/',
    'Cache-Control': 'no-cache',
    'Pragma': 'no-cache',
  };

  // ── Try proxy first (if credentials configured) ──────────────────────────
  if (env.PROXY_USER && env.PROXY_PASS) {
    try {
      const response = await fetchWithProxyRotation(
        targetUrl,
        env.PROXY_USER,
        env.PROXY_PASS,
        headers
      );

      if (!response.ok) {
        throw new Error(`Proxy returned HTTP ${response.status}`);
      }

      return await response.text();

    } catch (proxyErr) {
      // All 10 proxies failed — fall through to direct fetch
      console.warn('[scraper] All proxies exhausted, falling back to direct fetch');
      await logError(env.DB, 'Proxy rotation exhausted', proxyErr, { urlSegment, targetUrl });
    }
  }

  // ── Direct fetch fallback (CF PoP IPs rotate naturally) ──────────────────
  const controller = new AbortController();
  const timeoutId  = setTimeout(() => controller.abort(), REQUEST_TIMEOUT);

  try {
    const response = await fetch(targetUrl, {
      signal: controller.signal,
      headers,
    });

    clearTimeout(timeoutId);

    if (!response.ok) {
      const errorText = await response.text();
      const msg = `GSMarena error ${response.status}: ${errorText}`;
      await logError(env.DB, msg, null, { urlSegment, targetUrl, status: response.status });
      throw new Error(msg);
    }

    return await response.text();

  } catch (err: any) {
    clearTimeout(timeoutId);
    if (err.name === 'AbortError') {
      await logError(env.DB, 'Direct fetch timeout', err, { urlSegment });
      throw new Error('Request timeout');
    }
    await logError(env.DB, 'Direct fetch error', err, { urlSegment });
    throw err;
  }
};

// ---------------------------------------------------------------------------
// Internal helpers
// ---------------------------------------------------------------------------

const slugify = (text: string): string =>
  text
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/(^-|-$)+/g, '');

const calculatePrice = (
  priceText: string,
  exchangeRate: number,
  markup: number
): PriceInfo => {
  const match = priceText.match(/(\d+)\s*EUR/i);
  if (match) {
    const priceEuro      = parseInt(match[1], 10);
    const priceBDT       = priceEuro * exchangeRate;
    const unofficialPrice = Math.floor(priceBDT / 100) * 100 + 100;
    const officialPrice   = Math.floor(unofficialPrice * (1 + markup));
    return { unofficial_price: unofficialPrice, official_price: officialPrice };
  }
  return { unofficial_price: 0, official_price: 0 };
};

const parseMemoryVariants = (memoryText: string): MemoryVariant[] => {
  const variants: MemoryVariant[] = [];
  memoryText.split(',').forEach(part => {
    const parts = part.trim().split(/\s+/);
    if (parts.length >= 2) {
      variants.push({ rom: parts[0].trim(), ram: parts[1].trim() });
    }
  });
  return variants;
};

const parseSpecifications = ($: cheerio.CheerioAPI): Record<string, any> => {
  const specs: Record<string, any> = { hl: {} };

  $('#specs-list table').each((_i, el) => {
    const table         = $(el);
    const categoryTitle = table
      .find('tr th')
      .first()
      .text()
      .trim()
      .toLowerCase()
      .replace(/\s+/g, '_');

    if (categoryTitle) {
      specs[categoryTitle] = {};
      table.find('tr').each((_j, rowEl) => {
        const row   = $(rowEl);
        const title = row.find('.ttl').text().trim().toLowerCase().replace(/\s+/g, '_') || 'extra';
        const value = row.find('.nfo').text().trim();
        if (value) specs[categoryTitle][title] = value;
      });
    }
  });

  $('[data-spec]').each((_i, el) => {
    const specName  = $(el).attr('data-spec')?.replace(/\s+/g, '');
    const specValue = $(el).text().trim();
    if (specName && specValue) specs.hl[specName] = specValue;
  });

  return specs;
};

// ---------------------------------------------------------------------------
// Helper: extract phone list from .makers ul li
// ---------------------------------------------------------------------------

const extractMakerPhones = ($: cheerio.CheerioAPI): PhoneData[] =>
  $('.general-menu ul li, .makers ul li')
    .map((_i, el) => ({
      link: $(el).find('a').attr('href')?.replace('.php', '') ?? '',
      img:  $(el).find('img').attr('src') ?? '',
      name: $(el).find('strong').text().trim(),
    }))
    .get()
    .filter((p: PhoneData) => p.name !== '');

// ---------------------------------------------------------------------------
// Public: all brands list
// ---------------------------------------------------------------------------

export const parseHome = async (env: Env, forceRefresh = false): Promise<PhoneData[]> => {
  const cacheKey = 'gsmarena_home';

  if (!forceRefresh) {
    const cached = await getFromCache(env.DB, cacheKey);
    if (cached) return cached as PhoneData[];
  }

  try {
    const html = await getScrapedContent(env, '');
    const $    = cheerio.load(html);

    const phoneData: PhoneData[] = $('ul li a[href*="-phones-"]')
      .map((_i, el) => ({
        link: $(el).attr('href')?.replace('.php', '') ?? '',
        img:  '',
        name: $(el).text().trim(),
      }))
      .get()
      .filter((p: PhoneData) => p.name !== '');

    await setInCache(env.DB, cacheKey, phoneData, TTL_LIST);
    return phoneData;
  } catch (err) {
    await logError(env.DB, 'Error parsing home page', err, { cacheKey });
    throw err;
  }
};

// ---------------------------------------------------------------------------
// Helper: parse sidebar module (shared by latest & in-stores)
// ---------------------------------------------------------------------------

const parseSidebarModule = async (
  env: Env,
  cacheKey: string,
  heading: string,
  forceRefresh: boolean
): Promise<PhoneData[]> => {
  if (!forceRefresh) {
    const cached = await getFromCache(env.DB, cacheKey);
    if (cached) return cached as PhoneData[];
  }

  try {
    const html = await getScrapedContent(env, '');
    const $    = cheerio.load(html);

    let targetModule: cheerio.Cheerio<any> | null = null;
    $('.module.module-phones.module-latest').each((_i, el) => {
      const h4 = $(el).find('h4.section-heading').first().text().trim();
      if (h4.toLowerCase() === heading.toLowerCase()) {
        targetModule = $(el);
        return false;
      }
    });

    if (!targetModule) {
      await logError(env.DB, `Module "${heading}" not found`, null, { cacheKey });
      return [];
    }

    const phoneData: PhoneData[] = (targetModule as cheerio.Cheerio<any>)
      .find('a.module-phones-link')
      .map((_i, el) => ({
        link: ($(el).attr('href') ?? '').replace('.php', ''),
        img:  $(el).find('img').attr('src') ?? '',
        name: $(el).text().replace(/\r?\n/g, '').trim(),
      }))
      .get()
      .filter((p: PhoneData) => p.name !== '');

    await setInCache(env.DB, cacheKey, phoneData, TTL_LIST);
    return phoneData;
  } catch (err) {
    await logError(env.DB, `Error parsing "${heading}"`, err, { cacheKey });
    throw err;
  }
};

export const parseLatestDevices = (env: Env, forceRefresh = false) =>
  parseSidebarModule(env, 'gsmarena_latest', 'Latest devices', forceRefresh);

export const parseInStoresNow = (env: Env, forceRefresh = false) =>
  parseSidebarModule(env, 'gsmarena_instores', 'In stores now', forceRefresh);

// ---------------------------------------------------------------------------
// Public: brand phones with pagination (depth 1–3)
// ---------------------------------------------------------------------------

export const parseBrand = async (
  env: Env,
  brand: string,
  forceRefresh = false,
  pages = 1
): Promise<{ phones: PhoneData[]; pages: number; totalCount: number }> => {
  const depth    = Math.min(Math.max(1, pages), 3);
  const cacheKey = `gsmarena_brand_${brand}_p${depth}`;

  if (!forceRefresh) {
    const cached = await getFromCache(env.DB, cacheKey);
    if (cached) return cached as { phones: PhoneData[]; pages: number; totalCount: number };
  }

  try {
    const slugMatch = brand.match(/^(.*)-phones-(\d+)$/);

    let brandNameText = '';
    if (brand !== 'rumored') {
      const rawName = slugMatch ? slugMatch[1] : brand;
      brandNameText = rawName
        .split('-')
        .map(word => word.charAt(0).toUpperCase() + word.slice(1))
        .join(' ');
    }

    const fetchPage = async (page: number): Promise<PhoneData[]> => {
      let urlPath: string;
      if (brand === 'rumored') {
        urlPath = page === 1 ? 'rumored.php3' : `rumored-f-0-0-p${page}.php3`;
      } else if (!slugMatch || page === 1) {
        urlPath = `${brand}.php`;
      } else {
        const [, name, id] = slugMatch;
        urlPath = `${name}-phones-f-${id}-0-p${page}.php`;
      }

      const html   = await getScrapedContent(env, urlPath);
      const phones = extractMakerPhones(cheerio.load(html));

      return phones.map(p => {
        let newName = p.name;
        if (brandNameText && !newName.toLowerCase().startsWith(brandNameText.toLowerCase())) {
          newName = `${brandNameText} ${newName}`;
        }
        newName = newName.replace(/\+/g, ' Plus').replace(/\s+/g, ' ').trim();
        return { ...p, name: newName };
      });
    };

    const pageResults = await Promise.all(
      Array.from({ length: depth }, (_, i) => fetchPage(i + 1))
    );

    const phones = pageResults.flat();
    const result = { phones, pages: depth, totalCount: phones.length };

    await setInCache(env.DB, cacheKey, result, TTL_LIST);
    return result;
  } catch (err) {
    await logError(env.DB, 'Error parsing brand page', err, { brand, pages: depth });
    throw err;
  }
};

// ---------------------------------------------------------------------------
// Google Cache fetch — for phone specs pages only
// Tries to get a cached copy from Google before hitting GSMarena directly.
// Strips Google's injected header wrapper from the response HTML.
// ---------------------------------------------------------------------------

const fetchViaGoogleCache = async (targetUrl: string): Promise<string> => {
  const cacheUrl = `https://webcache.googleusercontent.com/search?q=cache:${encodeURIComponent(targetUrl)}&strip=1`;

  const controller = new AbortController();
  const timeoutId  = setTimeout(() => controller.abort(), 10_000);

  try {
    const response = await fetch(cacheUrl, {
      signal: controller.signal,
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/122.0.0.0 Safari/537.36',
        'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
        'Accept-Language': 'en-US,en;q=0.9',
        'Referer': 'https://www.google.com/',
      },
    });

    clearTimeout(timeoutId);

    if (!response.ok) {
      throw new Error(`Google Cache returned HTTP ${response.status}`);
    }

    const html = await response.text();

    // Google injects a header bar at the top — strip everything before <html
    const htmlStart = html.indexOf('<!DOCTYPE') !== -1
      ? html.indexOf('<!DOCTYPE')
      : html.indexOf('<html');

    return htmlStart > 0 ? html.slice(htmlStart) : html;

  } catch (err: any) {
    clearTimeout(timeoutId);
    throw new Error(`Google Cache failed: ${err.message}`);
  }
};

// ---------------------------------------------------------------------------
// Public: full phone specs + smart-TTL caching
// ---------------------------------------------------------------------------

export const parsePhoneData = async (
  env: Env,
  item: string,
  forceRefresh = false
): Promise<PhoneDetails> => {
  const cacheKey     = `gsmarena_phone_${item}`;
  const exchangeRate = parseFloat(env.EXCHANGE_RATE);
  const markup       = parseFloat(env.PRICE_MARKUP);

  if (!forceRefresh) {
    const cached = await getFromCache(env.DB, cacheKey);
    if (cached) return cached as PhoneDetails;
  }

  // ── Fetch order for specs: Google Cache → proxy → direct ─────────────────
  let html: string;
  const targetUrl = `https://www.gsmarena.com/${item}.php`;

  try {
    console.log(`[scraper] Trying Google Cache for ${item}`);
    html = await fetchViaGoogleCache(targetUrl);
    console.log(`[scraper] Google Cache hit for ${item}`);
  } catch (googleErr) {
    console.warn(`[scraper] Google Cache failed for ${item}, falling back to proxy/direct`);
    await logError(env.DB, 'Google Cache failed', googleErr, { item, targetUrl });
    // Fall back to normal scraper (proxy → direct)
    html = await getScrapedContent(env, `${item}.php`);
  }

  try {
    const $    = cheerio.load(html);

    const data: PhoneDetails  = {};
    const scriptText = $('script:contains("HISTORY_ITEM_ID")').first().html() ?? '';

    if (scriptText) {
      const extract = (pattern: RegExp) => pattern.exec(scriptText)?.[1];

      const name  = extract(/HISTORY_ITEM_NAME = "(.*?)";/);
      const image = extract(/HISTORY_ITEM_IMAGE = "(.*?)";/);
      const url   = extract(/HISTORY_ITEM_URL = "(.*?)";/);

      if (name) {
        data.modelName  = name;
        data.slug       = slugify(name);
        const firstPart = data.slug.split(/[-_]/)[0];
        if (firstPart) {
          data.brand = firstPart.charAt(0).toUpperCase() + firstPart.slice(1);
        }
      }
      if (image) data.imageUrl = image;
      if (url)   data.source   = url;

      const priceEl = $('td[data-spec="price"]');
      if (priceEl.length > 0) {
        data.price = calculatePrice(priceEl.text().trim(), exchangeRate, markup);
      }

      const memoryText = $('td[data-spec="internalmemory"]').text().trim();
      if (memoryText) data.variants = parseMemoryVariants(memoryText);

      data.specifications = parseSpecifications($);
    } else {
      await logError(env.DB, 'No script data found for phone', null, { item });
    }

    // ── Smart TTL ────────────────────────────────────────────────────────────
    let ttl = TTL_PHONE_DEFAULT;

    const specs  = data.specifications ?? {};
    const status = specs.launch?.status ?? '';

    // Available device → cache 1 week (price may change)
    if (status.toLowerCase().includes('available')) {
      ttl = TTL_PHONE_WEEK;
    }

    // Fully reviewed device → cache 3 months (stable data)
    const tests = specs.our_tests ?? {};
    if (tests.performance && tests.display && tests.loudspeaker && tests.battery) {
      ttl = TTL_PHONE_3MONTHS;
    }

    await setInCache(env.DB, cacheKey, data, ttl);
    return data;

  } catch (err) {
    await logError(env.DB, 'Error parsing phone data', err, { item, cacheKey });
    throw err;
  }
};