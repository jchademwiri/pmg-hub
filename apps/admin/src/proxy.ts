import { NextResponse, type NextRequest } from 'next/server';
import { auth } from '@/lib/auth';
import { checkRateLimit } from '@/lib/rate-limit';

type AuthSession = {
  user?: {
    isActive?: boolean;
  };
} | null;

// Bounded fallback limiter when Upstash Redis is not configured
const rateLimitMap = new Map<string, { count: number; windowStart: number }>();
const RATE_LIMIT_MAX = 10;
const RATE_LIMIT_WINDOW_MS = 60_000;

function extractClientIp(request: NextRequest): string {
  const xff = request.headers.get('x-forwarded-for');
  if (xff) {
    const first = xff.split(',')[0]?.trim();
    if (first) return first;
  }
  return request.headers.get('x-real-ip') ?? 'unknown';
}

function isMemoryRateLimited(ip: string): boolean {
  const now = Date.now();
  if (rateLimitMap.size > 1000) {
    for (const [key, entry] of rateLimitMap.entries()) {
      if (now - entry.windowStart >= RATE_LIMIT_WINDOW_MS) {
        rateLimitMap.delete(key);
      }
    }
    if (rateLimitMap.size > 1000) rateLimitMap.clear();
  }

  const entry = rateLimitMap.get(ip);
  if (!entry || now - entry.windowStart >= RATE_LIMIT_WINDOW_MS) {
    rateLimitMap.set(ip, { count: 1, windowStart: now });
    return false;
  }
  if (entry.count >= RATE_LIMIT_MAX) return true;
  entry.count++;
  return false;
}

export async function proxy(request: NextRequest): Promise<NextResponse> {
  const { pathname } = request.nextUrl;

  // Rate limit auth and Quick Receipt Snap endpoints using Upstash Redis (with bounded fallback)
  if (pathname.startsWith('/api/auth/') || pathname.startsWith('/api/quick-snap/')) {
    const ip = extractClientIp(request);
    const hasUpstash = Boolean(
      (process.env.UPSTASH_REDIS_REST_URL || process.env.KV_REST_API_URL) &&
      (process.env.UPSTASH_REDIS_REST_TOKEN || process.env.KV_REST_API_TOKEN),
    );
    if (hasUpstash) {
      const prefix = pathname.startsWith('/api/quick-snap/') ? 'admin-quick-snap' : 'admin-auth';
      const rl = await checkRateLimit(`${prefix}:${ip}`, RATE_LIMIT_MAX, '60 s');
      if (!rl.success) {
        return new NextResponse('Too Many Requests', { status: 429 });
      }
    } else if (isMemoryRateLimited(ip)) {
      return new NextResponse('Too Many Requests', { status: 429 });
    }
  }

  // Allow auth, health, robots, cron, and PIN-gated Quick Receipt Snap routes through.
  // Cron routes enforce CRON_SECRET and Quick Snap enforces 6-digit PIN / signed cookie internally.
  if (
    pathname === '/login' ||
    pathname.startsWith('/login/') ||
    pathname === '/api/health' ||
    pathname === '/robots.txt' ||
    pathname.startsWith('/api/auth/') ||
    pathname.startsWith('/api/cron/') ||
    pathname === '/snap' ||
    pathname.startsWith('/api/quick-snap/')
  ) {
    return NextResponse.next();
  }

  // Allow the public invite acceptance route through
  if (pathname === '/invite') {
    return NextResponse.next();
  }

  // Require session cookie for all other routes
  const sessionToken =
    request.cookies.get('__Secure-better-auth.session_token') ??
    request.cookies.get('better-auth.session_token');
  if (!sessionToken) {
    return NextResponse.redirect(new URL('/login', request.url));
  }

  // Validate session directly via the DB adapter - no internal HTTP fetch
  try {
    const fetchSession = auth.api.getSession as (args: {
      headers: Headers;
    }) => Promise<AuthSession>;
    const session = await fetchSession({
      headers: request.headers,
    });

    if (!session?.user) {
      return NextResponse.redirect(new URL('/login', request.url));
    }

    // Reject inactive users even if session cookie is present
    if ((session.user as { isActive?: boolean }).isActive === false) {
      const response = NextResponse.redirect(new URL('/login', request.url));
      response.cookies.delete('better-auth.session_token');
      response.cookies.delete('__Secure-better-auth.session_token');
      return response;
    }
  } catch {
    // Session validation failed - redirect to login
    return NextResponse.redirect(new URL('/login', request.url));
  }

  return NextResponse.next();
}

export const config = {
  matcher: [
    '/((?!_next/static|_next/image|favicon\\.ico|sitemap\\.xml|robots\\.txt|.*\\.(?:png|jpg|jpeg|gif|svg|webp|ico|woff|woff2|ttf|otf)).*)',
  ],
};
