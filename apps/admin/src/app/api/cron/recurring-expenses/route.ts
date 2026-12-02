import { NextResponse } from 'next/server';
import { authorizeCronRequest } from '@/lib/cron-auth';
import { autoPostRecurringExpenses } from '@/lib/cron/recurring-expenses';

export const dynamic = 'force-dynamic';
export const maxDuration = 300;

export async function GET(req: Request) {
  const unauthorized = authorizeCronRequest(req);
  if (unauthorized) return unauthorized;

  try {
    const result = await autoPostRecurringExpenses();

    if (!result.success && result.postedCount === 0 && result.errors.length > 0) {
      console.error('[CRON:RECURRING_EXPENSES] Run failed:', result.errors);
      return NextResponse.json(
        {
          success: false,
          date: result.date,
          dueCount: result.dueCount,
          postedCount: result.postedCount,
          skippedCount: result.skippedCount,
          errors: result.errors,
          timestamp: new Date().toISOString(),
        },
        { status: 500 },
      );
    }

    return NextResponse.json({
      success: result.success,
      date: result.date,
      dueCount: result.dueCount,
      postedCount: result.postedCount,
      skippedCount: result.skippedCount,
      postedExpenseIds: result.postedExpenseIds,
      errors: result.errors,
      timestamp: new Date().toISOString(),
    });
  } catch (err: unknown) {
    console.error('[CRON:RECURRING_EXPENSES] Unexpected error:', err);
    return NextResponse.json(
      {
        success: false,
        error: err instanceof Error ? err.message : 'Failed to auto-post recurring expenses.',
      },
      { status: 500 },
    );
  }
}
