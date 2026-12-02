import { NextResponse } from 'next/server';
import { authorizeCronRequest } from '@/lib/cron-auth';
import { runBillingDigestInternal } from '@/lib/cron/internal-runners';

export const dynamic = 'force-dynamic';
export const maxDuration = 300;

export async function GET(req: Request) {
  const unauthorized = authorizeCronRequest(req);
  if (unauthorized) return unauthorized;

  try {
    const result = await runBillingDigestInternal();

    if (!result.success) {
      console.error('[CRON:BILLING_DIGEST] Digest failed:', result.error);
      return NextResponse.json(
        {
          success: false,
          error: result.error,
          timestamp: new Date().toISOString(),
        },
        { status: 500 },
      );
    }

    return NextResponse.json({
      success: true,
      message: result.message,
      resendEmailId: result.resendEmailId,
      dispatchesCount: result.dispatchesCount,
      skippedCount: result.skippedCount,
      errorsCount: result.errorsCount,
      timestamp: new Date().toISOString(),
    });
  } catch (err: unknown) {
    console.error('[CRON:BILLING_DIGEST] Error:', err);
    return NextResponse.json(
      {
        success: false,
        error: err instanceof Error ? err.message : 'Failed to execute billing digest cron.',
      },
      { status: 500 },
    );
  }
}
