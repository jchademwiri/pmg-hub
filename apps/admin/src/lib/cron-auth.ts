import crypto from 'node:crypto';
import { NextResponse } from 'next/server';

export function authorizeCronRequest(req: Request) {
  const secret = process.env.CRON_SECRET;
  const authHeader = req.headers.get('authorization');

  if (!secret || !authHeader) {
    return new NextResponse('Unauthorized', { status: 401 });
  }

  const expectedBuf = Buffer.from(`Bearer ${secret}`, 'utf8');
  const actualBuf = Buffer.from(authHeader, 'utf8');

  if (expectedBuf.length !== actualBuf.length || !crypto.timingSafeEqual(actualBuf, expectedBuf)) {
    return new NextResponse('Unauthorized', { status: 401 });
  }

  return null;
}
