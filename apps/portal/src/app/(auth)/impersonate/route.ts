import { NextRequest, NextResponse } from 'next/server';
import { createHmac, randomUUID, timingSafeEqual } from 'node:crypto';
import { Redis } from '@upstash/redis';
import { getDb, session as sessionTable, user, clients, eq, and } from '@pmg/db';

const TOKEN_TTL_MS = 5 * 60_000; // 5 minutes
const SESSION_TTL_MS = 24 * 60 * 60 * 1000; // 24 hours

const redisUrl = process.env.UPSTASH_REDIS_REST_URL || process.env.KV_REST_API_URL;
const redisToken = process.env.UPSTASH_REDIS_REST_TOKEN || process.env.KV_REST_API_TOKEN;
const redis = redisUrl && redisToken ? new Redis({ url: redisUrl, token: redisToken }) : null;

export async function GET(request: NextRequest) {
  try {
    const { searchParams } = new URL(request.url);
    const token = searchParams.get('token');
    const clientId = searchParams.get('cid');
    const adminUserId = searchParams.get('uid');
    const timestamp = searchParams.get('ts');

    // Validate all params present
    if (!token || !clientId || !adminUserId || !timestamp) {
      return redirectToLogin(request);
    }

    const ts = Number(timestamp);
    const ageMs = Date.now() - ts;
    if (isNaN(ts) || ageMs < -60_000 || ageMs > TOKEN_TTL_MS) {
      return redirectToLogin(request);
    }

    const secret = process.env.IMPERSONATION_SHARED_SECRET;
    const authSecret = process.env.BETTER_AUTH_SECRET;
    if (!secret || !authSecret) {
      console.error('[Impersonate] Required impersonation/auth secret not configured');
      return redirectToLogin(request);
    }

    // Verify HMAC using constant-time comparison
    const expectedHmac = createHmac('sha256', secret)
      .update(`${clientId}:${adminUserId}:${ts}`)
      .digest('hex');

    const tokenBuf = Buffer.from(token);
    const expectedBuf = Buffer.from(expectedHmac);
    if (tokenBuf.length !== expectedBuf.length || !timingSafeEqual(tokenBuf, expectedBuf)) {
      return redirectToLogin(request);
    }

    // Enforce single-use nonce consumption in Upstash Redis when configured
    if (redis) {
      const nonceResult = await redis.set(`impersonate:nonce:${token}`, '1', {
        ex: Math.ceil(TOKEN_TTL_MS / 1000) + 60,
        nx: true,
      });
      if (!nonceResult) {
        return redirectToLogin(request);
      }
    }

    const db = getDb();

    // Verify the admin user exists, is active, and has admin/super_admin role
    const [adminUser] = await db.select().from(user).where(eq(user.id, adminUserId)).limit(1);

    if (
      !adminUser ||
      adminUser.isActive === false ||
      !['admin', 'super_admin'].includes(adminUser.role || '')
    ) {
      return redirectToLogin(request);
    }

    // Verify the client exists and is active
    const [targetClient] = await db
      .select({ id: clients.id })
      .from(clients)
      .where(and(eq(clients.id, clientId), eq(clients.isActive, true)))
      .limit(1);

    if (!targetClient) {
      return redirectToLogin(request);
    }

    // Create a portal session for the admin
    const sessionId = randomUUID();
    const sessionToken = randomUUID();
    const now = new Date();
    const expiresAt = new Date(now.getTime() + SESSION_TTL_MS);
    const xff = request.headers.get('x-forwarded-for');
    const clientIp = xff
      ? xff.split(',')[0]?.trim()
      : (request.headers.get('x-real-ip') ?? undefined);

    await db.insert(sessionTable).values({
      id: sessionId,
      token: sessionToken,
      userId: adminUserId,
      expiresAt,
      createdAt: now,
      updatedAt: now,
      ipAddress: clientIp,
      userAgent: request.headers.get('user-agent') ?? undefined,
    });

    // Build response redirecting to dashboard
    const response = NextResponse.redirect(new URL('/dashboard', request.url));

    const isProd = process.env.NODE_ENV === 'production';
    const secureCookiePrefix = isProd ? '__Secure-' : '';

    // Clear ALL stale Better Auth cookies first
    const clearOpts = {
      path: '/',
      httpOnly: true,
      secure: isProd,
      sameSite: 'lax' as const,
      maxAge: 0,
    };
    response.cookies.set(`${secureCookiePrefix}better-auth.session_token`, '', clearOpts);
    response.cookies.set(`${secureCookiePrefix}better-auth.session_data`, '', clearOpts);
    response.cookies.set(`${secureCookiePrefix}better-auth.dont_remember`, '', clearOpts);
    response.cookies.set(`${secureCookiePrefix}better-auth.account_data`, '', clearOpts);

    // Set the new impersonation session
    const sessionSignature = createHmac('sha256', authSecret)
      .update(sessionToken)
      .digest('base64url');
    const signedSessionValue = `${sessionToken}.${sessionSignature}`;

    response.cookies.set(`${secureCookiePrefix}better-auth.session_token`, signedSessionValue, {
      path: '/',
      httpOnly: true,
      secure: isProd,
      sameSite: 'lax',
      maxAge: Math.floor(SESSION_TTL_MS / 1000),
    });

    // Set the impersonation cookie for getPortalSession() to pick up
    response.cookies.set('impersonate_client_id', clientId, {
      path: '/',
      httpOnly: true,
      secure: isProd,
      sameSite: 'lax',
      maxAge: 86400, // 24 hours
    });

    return response;
  } catch (err) {
    console.error('[Impersonate] Failed to process impersonation request:', err);
    return redirectToLogin(request);
  }
}

function redirectToLogin(request: NextRequest): NextResponse {
  return NextResponse.redirect(new URL('/login', request.url));
}
