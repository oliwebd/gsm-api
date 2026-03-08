// src/lib/scraping.ts
import * as cheerio from 'cheerio';
import { getFromCache, setInCache } from './cache';
import { logError } from './logError';
import type { Env, PhoneData, PhoneDetails, PriceInfo, MemoryVariant } from '../types';

const REQUEST_TIMEOUT = 30_000; // ScraperAPI can be slower, give it 30 s

const SCRAPER_API_KEY = '62057244a977eca69b0d9df0c0b8f490';

// ---------------------------------------------------------------------------
// TTL Constants (Seconds)
// ---------------------------------------------------------------------------
const TTL_LIST = 6 * 60 * 60; // 6 hours
const TTL_PHONE_DEFAULT = 72 * 60 * 60; // 72 hours
const TTL_PHONE_WEEK = 7 * 24 * 60 * 60; // 1 week
const TTL_PHONE_3MONTHS = 90 * 24 * 60 * 60; // 90 days (approx 3 months)

// ---------------------------------------------------------------------------
// Internal helpers
// ---------------------------------------------------------------------------

/**
 * Tier 1: Direct fetch to GSMarena (No proxy)
 * Attempt this first for non-critical pages to save ScraperAPI credits.
 */
const getRawContent = async (env: Env, urlSegment: string): Promise<string> => {
  const modifiedSegment = urlSegment ? urlSegment.replace(/\+/g, '_plus') : '';
  const targetUrl = modifiedSegment
    ? `https://www.gsmarena.com/${modifiedSegment}`
    : `https://www.gsmarena.com/`;

  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), 10_000); // Faster timeout for raw 

  try {
    const response = await fetch(targetUrl, {
      signal: controller.signal,
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/120.0.0.0 Safari/537.36',
        'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
        'Accept-Language': 'en-US,en;q=0.5',
        'Referer': 'https://www.gsmarena.com/',
      },
    });

    clearTimeout(timeoutId);

    if (!response.ok) {
      throw new Error(`Raw fetch failed with status ${response.status}`);
    }

    return await response.text();
  } catch (err: any) {
    clearTimeout(timeoutId);
    throw err;
  }
};

/**
 * Tier 2: ScraperAPI fetch (Proxy)
 * Used for critical pages or as a fallback when direct fetch is blocked.
 */
const getScraperContent = async (env: Env, urlSegment: string): Promise<string> => {
  const modifiedSegment = urlSegment ? urlSegment.replace(/\+/g, '_plus') : '';
  const targetUrl = modifiedSegment
    ? `https://www.gsmarena.com/${modifiedSegment}`
    : `https://www.gsmarena.com/`;

  const scraperUrl =
    `https://api.scraperapi.com/?api_key=${SCRAPER_API_KEY}` +
    `&url=${encodeURIComponent(targetUrl)}` +
    `&country_code=us&device_type=desktop&max_cost=1`;

  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), REQUEST_TIMEOUT);

  try {
    const response = await fetch(scraperUrl, { signal: controller.signal });

    clearTimeout(timeoutId);

    if (!response.ok) {
      const respBody = await response.text();
      const status = response.status;
      const msg = `ScraperAPI error ${status}: ${response.statusText}`;

      const headersObject: Record<string, string> = {};
      const sensitiveHeaders = ['set-cookie', 'authorization', 'cookie'];
      response.headers.forEach((value, key) => {
        if (!sensitiveHeaders.includes(key.toLowerCase())) {
          headersObject[key] = value;
        }
      });

      await logError(env.DB, msg, null, {
        urlSegment,
        targetUrl,
        status,
        statusText: response.statusText,
        headers: headersObject,
        bodySnippet: respBody.slice(0, 1000),
      });
      throw new Error(msg);
    }

    return await response.text();

  } catch (err: any) {
    clearTimeout(timeoutId);
    if (err.name === 'AbortError') {
      await logError(env.DB, 'ScraperAPI timeout', err, { urlSegment, targetUrl });
      throw new Error('ScraperAPI timeout');
    }
    if (!(err.message && err.message.startsWith('ScraperAPI error'))) {
      await logError(env.DB, 'ScraperAPI fetch error', err, { urlSegment, targetUrl });
    }
    throw err;
  }
};

/**
 * Tier 3: Smart Fetch
 * Tries Raw first, then ScraperAPI.
 */
const getSmartContent = async (env: Env, urlSegment: string): Promise<string> => {
  try {
    return await getRawContent(env, urlSegment);
  } catch (err) {
    console.warn(`[scrape] Raw fetch failed for "${urlSegment}", falling back to ScraperAPI...`);
    return await getScraperContent(env, urlSegment);
  }
};

const slugify = (text: string): string =>
  text
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/(^-|-$)+/g, '');

const calculatePrice = (priceText: string, exchangeRate: number, markup: number): PriceInfo => {
  const match = priceText.match(/(\d+)\s*EUR/i);
  if (match) {
    const priceEuro = parseInt(match[1], 10);
    const priceBDT = priceEuro * exchangeRate;
    const unofficialPrice = Math.floor(priceBDT / 100) * 100 + 100;
    const officialPrice = Math.floor(unofficialPrice * (1 + markup));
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
    const table = $(el);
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
        const row = $(rowEl);
        const title =
          row.find('.ttl').text().trim().toLowerCase().replace(/\s+/g, '_') || 'extra';
        const value = row.find('.nfo').text().trim();
        if (value) specs[categoryTitle][title] = value;
      });
    }
  });

  $('[data-spec]').each((_i, el) => {
    const specName = $(el).attr('data-spec')?.replace(/\s+/g, '');
    const specValue = $(el).text().trim();
    if (specName && specValue) specs.hl[specName] = specValue;
  });

  return specs;
};

// ---------------------------------------------------------------------------
// Public parse functions
// ---------------------------------------------------------------------------

export const parseHome = async (env: Env, forceRefresh = false): Promise<PhoneData[]> => {
  const cacheKey = 'gsmarena_home';

  if (!forceRefresh) {
    const cached = await getFromCache(env.DB, cacheKey);
    if (cached) return cached as PhoneData[];
  }

  try {
    const html = await getSmartContent(env, '');
    const $ = cheerio.load(html);

    const phoneData: PhoneData[] = $('ul li a[href*="-phones-"]')
      .map((_i, el) => ({
        link: $(el).attr('href')?.replace('.php', '') ?? '',
        img: '',
        name: $(el).text().trim(),
      }))
      .get()
      .filter(p => p.name !== '');

    await setInCache(env.DB, cacheKey, phoneData, TTL_LIST);
    return phoneData;
  } catch (err) {
    await logError(env.DB, 'Error parsing home page', err, { cacheKey });
    throw err;
  }
};

// ---------------------------------------------------------------------------
// Parse sidebar phone module (shared by latest & in-stores)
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
    const html = await getSmartContent(env, '');
    const $ = cheerio.load(html);

    // Find the module whose h4 matches the heading
    let targetModule: cheerio.Cheerio<any> | null = null;
    $('.module.module-phones.module-latest').each((_i, el) => {
      const h4 = $(el).find('h4.section-heading').first().text().trim();
      if (h4.toLowerCase() === heading.toLowerCase()) {
        targetModule = $(el);
        return false; // break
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
        img: $(el).find('img').attr('src') ?? '',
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
// Helper: parse .makers ul li from already-loaded HTML
// ---------------------------------------------------------------------------

const extractMakerPhones = ($: cheerio.CheerioAPI): PhoneData[] =>
  $('.general-menu ul li, .makers ul li')
    .map((_i, el) => ({
      link: $(el).find('a').attr('href')?.replace('.php', '') ?? '',
      img: $(el).find('img').attr('src') ?? '',
      name: $(el).find('strong').text().trim(),
    }))
    .get()
    .filter((p: PhoneData) => p.name !== '');

// ---------------------------------------------------------------------------
// Public: parse a brand page (with optional pagination depth 1–3)
// ---------------------------------------------------------------------------

export const parseBrand = async (
  env: Env,
  brand: string,
  forceRefresh = false,
  pages = 1
): Promise<{ phones: PhoneData[]; pages: number; totalCount: number }> => {
  const depth = Math.min(Math.max(1, pages), 3); // clamp 1–3
  const cacheKey = `gsmarena_brand_${brand}_p${depth}`;

  if (!forceRefresh) {
    const cached = await getFromCache(env.DB, cacheKey);
    if (cached) return cached as { phones: PhoneData[]; pages: number; totalCount: number };
  }

  try {
    // Derive paginated URL from slug e.g. "samsung-phones-9"
    // Page 1 → samsung-phones-9.php
    // Page N → samsung-phones-f-9-0-pN.php
    const slugMatch = brand.match(/^(.*)-phones-(\d+)$/);

    let brandNameText = '';
    if (brand !== 'rumored') {
      const rawName = slugMatch ? slugMatch[1] : brand;
      brandNameText = rawName.split('-').map(word => word.charAt(0).toUpperCase() + word.slice(1)).join(' ');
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
      const html = await getSmartContent(env, urlPath);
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

    // Fetch all requested pages in parallel
    const pagePromises = Array.from({ length: depth }, (_, i) => fetchPage(i + 1));
    const pageResults = await Promise.all(pagePromises);

    const phones = pageResults.flat();
    const result = { phones, pages: depth, totalCount: phones.length };

    await setInCache(env.DB, cacheKey, result, TTL_LIST);
    return result;
  } catch (err) {
    await logError(env.DB, 'Error parsing brand page', err, { brand, pages: depth });
    throw err;
  }
};


export const parsePhoneData = async (env: Env, item: string, forceRefresh = false): Promise<PhoneDetails> => {
  const cacheKey = `gsmarena_phone_${item}`;
  const exchangeRate = parseFloat(env.EXCHANGE_RATE);
  const markup = parseFloat(env.PRICE_MARKUP);

  if (!forceRefresh) {
    const cached = await getFromCache(env.DB, cacheKey);
    if (cached) return cached as PhoneDetails;
  }

  try {
    const html = await getScraperContent(env, `${item}.php`);
    const $ = cheerio.load(html);

    const data: PhoneDetails = {};
    const scriptText = $('script:contains("HISTORY_ITEM_ID")').first().html() ?? '';

    if (scriptText) {
      const extract = (pattern: RegExp) => pattern.exec(scriptText)?.[1];

      const name = extract(/HISTORY_ITEM_NAME = "(.*?)";/);
      const image = extract(/HISTORY_ITEM_IMAGE = "(.*?)";/);
      const url = extract(/HISTORY_ITEM_URL = "(.*?)";/);

      if (name) {
        data.modelName = name;
        data.slug = slugify(name);
        // Extract brand from slug: first part before any '-' or '_'
        const firstPart = data.slug.split(/[-_]/)[0];
        if (firstPart) {
          data.brand = firstPart.charAt(0).toUpperCase() + firstPart.slice(1);
        }
      }
      if (image) data.imageUrl = image;
      if (url) data.source = url;

      const priceEl = $('td[data-spec="price"]');
      if (priceEl.length > 0) data.price = calculatePrice(priceEl.text().trim(), exchangeRate, markup);

      const memoryText = $('td[data-spec="internalmemory"]').text().trim();
      if (memoryText) data.variants = parseMemoryVariants(memoryText);

      data.specifications = parseSpecifications($);
    } else {
      await logError(env.DB, 'No script data found for phone', null, { item });
    }

    // Determine Smart TTL
    let ttl = TTL_PHONE_DEFAULT;
    const specs = data.specifications || {};

    // Check for "Available" status -> 1 week
    const status = specs.launch?.status || '';
    if (status.toLowerCase().includes('available')) {
      ttl = TTL_PHONE_WEEK;
    }

    // Check for complete "our_tests" data -> 3 months (precedence)
    const tests = specs.our_tests || {};
    const hasPerformance = !!tests.performance;
    const hasDisplay = !!tests.display;
    const hasLoudspeaker = !!tests.loudspeaker;
    const hasBattery = !!tests.battery;

    if (hasPerformance && hasDisplay && hasLoudspeaker && hasBattery) {
      ttl = TTL_PHONE_3MONTHS;
    }

    await setInCache(env.DB, cacheKey, data, ttl);
    return data;
  } catch (err) {
    await logError(env.DB, 'Error parsing phone data', err, { item, cacheKey });
    throw err;
  }
};