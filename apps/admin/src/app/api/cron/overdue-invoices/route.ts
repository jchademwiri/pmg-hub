import { NextResponse } from 'next/server';
import { authorizeCronRequest } from '@/lib/cron-auth';
import { sweepOverdueInvoices } from '@/lib/cron/overdue-invoices';

export const dynamic = 'force-dynamic';
export const maxDuration = 300;

export async function GET(req: Request) {
  const unauthorized = authorizeCronRequest(req);
  if (unauthorized) return unauthorized;

  try {
    const result = await sweepOverdueInvoices();

    if (!result.success) {
      console.error('[CRON:OVERDUE_INVOICES] Error:', result.error);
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
      date: result.date,
      updatedCount: result.updatedCount,
      updatedInvoiceIds: result.updatedInvoiceIds,
      documentNumbers: result.documentNumbers,
      timestamp: new Date().toISOString(),
    });
  } catch (err: unknown) {
    console.error('[CRON:OVERDUE_INVOICES] Unexpected error:', err);
    return NextResponse.json(
      {
        success: false,
        error: err instanceof Error ? err.message : 'Failed to sweep overdue invoices.',
      },
      { status: 500 },
    );
  }
}
