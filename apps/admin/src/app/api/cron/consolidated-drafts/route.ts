import { NextResponse } from 'next/server';
import { authorizeCronRequest } from '@/lib/cron-auth';
import { generateConsolidatedDraftInvoices } from '@/lib/cron/consolidated-drafts';

export const dynamic = 'force-dynamic';
export const maxDuration = 300;

export async function GET(req: Request) {
  const unauthorized = authorizeCronRequest(req);
  if (unauthorized) return unauthorized;

  try {
    const url = new URL(req.url);
    const forceParam = url.searchParams.get('force');
    const force = forceParam === '1' || forceParam === 'true';
    const asOfDate = url.searchParams.get('date') || undefined;

    const result = await generateConsolidatedDraftInvoices({ asOfDate, force });

    if (!result.success && result.generatedCount === 0 && result.errors.length > 0) {
      console.error('[CRON:CONSOLIDATED_DRAFTS] Run failed:', result.errors);
      return NextResponse.json(
        {
          success: false,
          date: result.date,
          period: result.period,
          generatedCount: result.generatedCount,
          errors: result.errors,
          timestamp: new Date().toISOString(),
        },
        { status: 500 },
      );
    }

    return NextResponse.json({
      success: result.success,
      skipped: result.skipped ?? false,
      reason: result.reason,
      date: result.date,
      period: result.period,
      generatedCount: result.generatedCount,
      drafts: result.drafts,
      emailSent: result.emailSent,
      emailSkippedReason: result.emailSkippedReason,
      errors: result.errors,
      timestamp: new Date().toISOString(),
    });
  } catch (err: unknown) {
    console.error('[CRON:CONSOLIDATED_DRAFTS] Unexpected error:', err);
    return NextResponse.json(
      {
        success: false,
        error:
          err instanceof Error
            ? err.message
            : 'Failed to generate consolidated month-end draft invoices.',
      },
      { status: 500 },
    );
  }
}
