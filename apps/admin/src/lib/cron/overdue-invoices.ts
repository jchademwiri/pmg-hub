import 'server-only';

import { revalidatePath } from 'next/cache';
import { getDb, invoices, and, inArray, sql } from '@pmg/db';
import { getSASTToday } from '@/lib/format';

export interface OverdueInvoiceSweepResult {
  success: boolean;
  date: string;
  updatedCount: number;
  updatedInvoiceIds: string[];
  documentNumbers: string[];
  error?: string;
}

/**
 * Atomically marks issued or partially paid invoices whose due date has passed
 * (in SAST) and whose remaining unpaid balance is strictly positive as `overdue`.
 * Idempotent: already-overdue, paid, void, written-off, draft, and zero-balance
 * invoices are untouched.
 */
export async function sweepOverdueInvoices(asOfDate?: string): Promise<OverdueInvoiceSweepResult> {
  const todayStr = asOfDate || getSASTToday();

  try {
    const db = getDb();

    const updated = await db
      .update(invoices)
      .set({
        status: 'overdue',
        updatedAt: new Date(),
      })
      .where(
        and(
          inArray(invoices.status, ['issued', 'partially_paid']),
          sql`${invoices.dueDate} IS NOT NULL`,
          sql`${invoices.dueDate} < ${todayStr}::date`,
          sql`(
            ${invoices.total}::numeric
            - COALESCE((SELECT SUM(pa.amount::numeric) FROM payment_allocations pa WHERE pa.invoice_id = ${invoices.id}), 0)
            - COALESCE((SELECT SUM(ca.amount::numeric) FROM credit_applications ca WHERE ca.invoice_id = ${invoices.id}), 0)
            - COALESCE(${invoices.writeOffAmount}::numeric, 0)
          ) > 0`,
        ),
      )
      .returning({
        id: invoices.id,
        documentNumber: invoices.documentNumber,
      });

    if (updated.length > 0) {
      try {
        revalidatePath('/billing/invoices');
        revalidatePath('/dashboard');
      } catch {
        // Ignore outside Next.js request context
      }
    }

    return {
      success: true,
      date: todayStr,
      updatedCount: updated.length,
      updatedInvoiceIds: updated.map((row) => row.id),
      documentNumbers: updated.map((row) => row.documentNumber),
    };
  } catch (err: unknown) {
    console.error('[CRON:OVERDUE_INVOICES] Sweep failed:', err);
    return {
      success: false,
      date: todayStr,
      updatedCount: 0,
      updatedInvoiceIds: [],
      documentNumbers: [],
      error: err instanceof Error ? err.message : 'Failed to sweep overdue invoices.',
    };
  }
}
