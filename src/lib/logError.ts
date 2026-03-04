// src/lib/logError.ts

import type { D1Database } from '@cloudflare/workers-types';

export const logError = async (
  db: D1Database,
  message: string,
  error: unknown,
  context?: Record<string, unknown>
): Promise<void> => {
  const stack = error instanceof Error ? error.stack ?? null : null;
  const contextStr = context ? JSON.stringify(context) : null;

  console.error(`[error] ${message}`, { context, error });

  try {
    await db
      .prepare(
        'INSERT INTO error_log (message, context, stack) VALUES (?, ?, ?)'
      )
      .bind(message, contextStr, stack)
      .run();
  } catch {
    // Silently swallow — logging should never throw
  }
};