import { NextResponse } from 'next/server';
import { authorizeCronRequest } from '@/lib/cron-auth';
import { runAutoClosePreviousMonthInternal } from '@/lib/cron/internal-runners';

export const dynamic = 'force-dynamic';
export const maxDuration = 300;

export async function GET(req: Request) {
  const unauthorized = authorizeCronRequest(req);
  if (unauthorized) return unauthorized;

  try {
    const result = await runAutoClosePreviousMonthInternal();
    return NextResponse.json({ success: true, ...result });
  } catch (err: unknown) {
    console.error('Error in close-month cron', err);
    return NextResponse.json({ success: false, error: 'Failed to close month.' }, { status: 500 });
  }
}
