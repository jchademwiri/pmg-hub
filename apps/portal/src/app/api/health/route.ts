import { NextResponse } from 'next/server';
import { getDb, sql } from '@pmg/db';
import { getPortalEnv } from '@/lib/env';

export const dynamic = 'force-dynamic';

export async function GET() {
  const timestamp = new Date().toISOString();
  try {
    getPortalEnv();
    const db = getDb();
    await db.execute(sql`SELECT 1`);
    return NextResponse.json(
      { status: 'ok', db: 'connected', timestamp },
      { status: 200, headers: { 'Cache-Control': 'no-store' } },
    );
  } catch (err) {
    console.error('[portal /api/health] Database probe failed:', err);
    return NextResponse.json(
      { status: 'degraded', db: 'unreachable', timestamp },
      { status: 503, headers: { 'Cache-Control': 'no-store' } },
    );
  }
}
