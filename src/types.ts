// src/types.ts

export interface Env {
  DB: D1Database;
  EXCHANGE_RATE: string;
  PRICE_MARKUP: string;
  CACHE_TTL_SECONDS: string;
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
  cached?: boolean;
  timestamp: string;
}
