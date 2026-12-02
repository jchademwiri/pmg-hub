import { NextResponse } from 'next/server';
import { authorizeCronRequest } from '@/lib/cron-auth';
import { runAutomatedStatementsInternal } from '@/lib/cron/internal-runners';

export const dynamic = 'force-dynamic';
export const maxDuration = 300;

export async function GET(req: Request) {
  const unauthorized = authorizeCronRequest(req);
  if (unauthorized) return unauthorized;

  try {
    const result = await runAutomatedStatementsInternal(undefined, {
      runType: 'auto',
    });

    return NextResponse.json({
      success: result.success ?? true,
      runType: result.runType,
      generatedCount: result.generatedCount,
      skippedZeroBalance: result.skippedZeroBalance,
      errors: result.errors,
      timestamp: new Date().toISOString(),
    });
  } catch (err: unknown) {
    console.error('Error in outstanding reminders auto cron:', err);
    return NextResponse.json(
      {
        success: false,
        error: 'Failed to process automated billing notifications.',
      },
      { status: 500 },
    );
  }
}
