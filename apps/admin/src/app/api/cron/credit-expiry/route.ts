import { NextResponse } from 'next/server';
import { authorizeCronRequest } from '@/lib/cron-auth';
import { runExpireCreditNotesInternal } from '@/lib/cron/internal-runners';

export const dynamic = 'force-dynamic';
export const maxDuration = 300;

export async function GET(req: Request) {
  const unauthorized = authorizeCronRequest(req);
  if (unauthorized) return unauthorized;

  try {
    const result = await runExpireCreditNotesInternal();
    if (result.error) {
      return NextResponse.json({ success: false, error: result.error }, { status: 500 });
    }
    return NextResponse.json({ success: true, expiredCount: result.expired });
  } catch (err: unknown) {
    console.error('Error in credit-expiry cron', err);
    return NextResponse.json(
      { success: false, error: 'Failed to expire credits.' },
      { status: 500 },
    );
  }
}
