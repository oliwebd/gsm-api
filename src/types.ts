// src/types.ts

export interface Env {
  DB: D1Database;
  EXCHANGE_RATE: string;     // e.g., "110"
  PRICE_MARKUP: string;      // e.g., "0.3" for 30%
  CACHE_TTL_SECONDS: string; // e.g., "259200" for 3 days
  ADMIN_KEY: string;         // Secret key for cache deletion endpoints
  ASSETS: Fetcher;           // Static assets binding for /fast/api/* routes
}

export interface PhoneData {
  link: string;
  img: string;
  name: string;
}

export interface PriceInfo {
  unofficial_price: number;
  official_price: number;
}

export interface MemoryVariant {
  rom: string;
  ram: string;
}

export interface PhoneDetails {
  modelName?: string;
  brand?: string;
  imageUrl?: string;
  slug?: string;
  source?: string;
  price?: PriceInfo;
  variants?: MemoryVariant[];
  specifications?: Record<string, any>;
}

export interface ApiResponse<T = unknown> {
  success: boolean;
  data?: T;
  error?: string;
  hint?: string;
  cached?: boolean;
  timestamp: string;
}