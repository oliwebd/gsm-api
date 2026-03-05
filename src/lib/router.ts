// src/lib/router.ts
// Minimal router for Cloudflare Workers.

export type Handler = (
  req: Request,
  params: Record<string, string>
) => Promise<Response> | Response;

interface Route {
  method: string;
  pattern: URLPattern;
  handler: Handler;
}

export class Router {
  private routes: Route[] = [];

  private add(method: string, path: string, handler: Handler) {
    this.routes.push({
      method,
      pattern: new URLPattern({ pathname: path }),
      handler,
    });
  }

  get(path: string, handler: Handler) { this.add('GET', path, handler); return this; }
  post(path: string, handler: Handler) { this.add('POST', path, handler); return this; }

  async handle(req: Request): Promise<Response | null> {
    const url = new URL(req.url);

    for (const route of this.routes) {
      if (route.method !== req.method) continue;
      const match = route.pattern.exec({ pathname: url.pathname });
      if (match) {
        const params = match.pathname.groups as Record<string, string>;
        return route.handler(req, params);
      }
    }
    return null;
  }
}

export const json = <T>(data: T, status = 200): Response =>
  new Response(JSON.stringify(data), {
    status,
    headers: {
      'Content-Type': 'application/json',
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Methods': 'GET, POST, DELETE, OPTIONS',
      'Access-Control-Allow-Headers': '*',
    },
  });

export const corsHeaders = () =>
  new Response(null, {
    status: 204,
    headers: {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Methods': 'GET, POST, DELETE, OPTIONS',
      'Access-Control-Allow-Headers': '*',
    },
  });