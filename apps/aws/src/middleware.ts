import { defineMiddleware } from "astro:middleware";
import { Ratelimit } from "@upstash/ratelimit";
import { Redis } from "@upstash/redis";

const rateLimitStore = new Map<string, { count: number; resetAt: number }>();
const RATE_LIMIT = 5;
const RATE_WINDOW_MS = 60 * 1000;

const RATE_LIMITED_ACTIONS = new Set([
  "submitContact",
  "bookService",
  "submitOnboarding",
  "submitDiscovery",
  "joinWaitlist",
]);

const upstashUrl =
  process.env.UPSTASH_REDIS_REST_URL || process.env.KV_REST_API_URL;
const upstashToken =
  process.env.UPSTASH_REDIS_REST_TOKEN || process.env.KV_REST_API_TOKEN;
const upstashRatelimit =
  upstashUrl && upstashToken
    ? new Ratelimit({
        redis: new Redis({ url: upstashUrl, token: upstashToken }),
        limiter: Ratelimit.slidingWindow(RATE_LIMIT, "60 s"),
        prefix: "aws-astro-rl",
      })
    : null;

function getClientIp(context: {
  clientAddress?: string;
  request: Request;
}): string {
  const xff = context.request.headers.get("x-forwarded-for");
  if (xff) {
    const first = xff.split(",")[0]?.trim();
    if (first) return first;
  }
  return (
    context.request.headers.get("x-real-ip") ||
    context.clientAddress ||
    "unknown"
  );
}

function isMemoryRateLimited(clientId: string): boolean {
  const now = Date.now();
  if (rateLimitStore.size > 1000) {
    for (const [key, record] of rateLimitStore.entries()) {
      if (now > record.resetAt) rateLimitStore.delete(key);
    }
    if (rateLimitStore.size > 1000) rateLimitStore.clear();
  }

  const record = rateLimitStore.get(clientId);
  if (!record || now > record.resetAt) {
    rateLimitStore.set(clientId, { count: 1, resetAt: now + RATE_WINDOW_MS });
    return false;
  }
  if (record.count >= RATE_LIMIT) return true;
  record.count++;
  return false;
}

async function isRateLimited(clientId: string): Promise<boolean> {
  if (upstashRatelimit) {
    try {
      const result = await upstashRatelimit.limit(clientId);
      return !result.success;
    } catch {
      // Fallback to bounded in-memory limiter when Redis is unreachable
    }
  }
  return isMemoryRateLimited(clientId);
}

const CSP_HEADER = [
  "default-src 'self'",
  "script-src 'self' 'unsafe-inline' https://challenges.cloudflare.com https://va.vercel-scripts.com https://www.googletagmanager.com",
  "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
  "font-src 'self' data: https://fonts.gstatic.com",
  "img-src 'self' data: blob: https:",
  "connect-src 'self' https://challenges.cloudflare.com https://vitals.vercel-insights.com https://www.google-analytics.com",
  "frame-src https://challenges.cloudflare.com",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "frame-ancestors 'none'",
].join("; ");

export const onRequest = defineMiddleware(async (context, next) => {
  const pathname = context.url.pathname;
  const actionName = pathname.replace(/^\/?_?actions\//, "");

  if (
    RATE_LIMITED_ACTIONS.has(actionName) &&
    context.request.method === "POST"
  ) {
    const clientIp = getClientIp(context);
    if (await isRateLimited(`aws:${actionName}:${clientIp}`)) {
      return new Response(
        JSON.stringify({
          error: "Too many requests. Please try again later.",
        }),
        {
          status: 429,
          headers: { "Content-Type": "application/json" },
        },
      );
    }
  }

  const response = await next();

  const isStaticAsset =
    pathname.startsWith("/_astro") ||
    /\.(js|css|png|jpg|jpeg|webp|avif|gif|svg|ico|woff2?)$/.test(pathname);
  const isDynamicActionOrPost =
    pathname.startsWith("/_actions") ||
    pathname.startsWith("/api") ||
    context.request.method !== "GET";

  if (isStaticAsset) {
    response.headers.set(
      "Cache-Control",
      "public, max-age=31536000, immutable",
    );
  } else if (isDynamicActionOrPost || pathname.startsWith("/onboard")) {
    response.headers.set(
      "Cache-Control",
      "no-cache, no-store, must-revalidate",
    );
  } else if (!response.headers.has("Cache-Control")) {
    response.headers.set(
      "Cache-Control",
      "public, max-age=0, s-maxage=3600, stale-while-revalidate=86400",
    );
  }

  response.headers.set(
    "Strict-Transport-Security",
    "max-age=31536000; includeSubDomains",
  );
  response.headers.set("Content-Security-Policy", CSP_HEADER);
  response.headers.set("X-Frame-Options", "DENY");
  response.headers.set("X-Content-Type-Options", "nosniff");
  response.headers.set("Referrer-Policy", "strict-origin-when-cross-origin");
  response.headers.set(
    "Permissions-Policy",
    "camera=(), microphone=(), geolocation=()",
  );

  return response;
});
