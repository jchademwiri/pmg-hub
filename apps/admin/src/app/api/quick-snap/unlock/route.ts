import { NextResponse } from 'next/server';
import {
  QUICK_SNAP_COOKIE_NAME,
  QUICK_SNAP_TTL_SECONDS,
  createQuickSnapToken,
  isQuickSnapConfigured,
  verifyQuickSnapPin,
} from '@/lib/quick-snap-auth';

export async function POST(request: Request) {
  if (!isQuickSnapConfigured()) {
    return NextResponse.json(
      { error: 'Quick Receipt Snap is not configured (set 6-digit QUICK_SNAP_PIN).' },
      { status: 503 },
    );
  }

  let pin = '';
  try {
    const body = (await request.json()) as { pin?: unknown };
    pin = typeof body?.pin === 'string' ? body.pin : '';
  } catch {
    return NextResponse.json({ error: 'Invalid request body.' }, { status: 400 });
  }

  if (!verifyQuickSnapPin(pin)) {
    return NextResponse.json({ error: 'Incorrect 6-digit PIN.' }, { status: 401 });
  }

  const token = createQuickSnapToken();
  if (!token) {
    return NextResponse.json({ error: 'Unable to create unlock session.' }, { status: 500 });
  }

  const response = NextResponse.json({ ok: true });
  response.cookies.set(QUICK_SNAP_COOKIE_NAME, token, {
    httpOnly: true,
    secure: process.env.NODE_ENV === 'production',
    sameSite: 'strict',
    path: '/',
    maxAge: QUICK_SNAP_TTL_SECONDS,
  });

  return response;
}

export async function DELETE() {
  const response = NextResponse.json({ ok: true });
  response.cookies.delete(QUICK_SNAP_COOKIE_NAME);
  return response;
}
