import {
  getSnapshotByPeriod,
  getFinancialSummaryForPeriod,
  insertSnapshot,
  closePeriod,
} from '@pmg/db';
import { getSASTParts } from '@/lib/format';
import { evaluatePreCloseChecks } from '@/lib/accounting/pre-close';

const PERIOD_PATTERN = /^\d{4}-\d{2}$/;

/**
 * Closes a month: guard, snapshot, then period status.
 *
 * Both close entry points — `closeMonth()` (dashboard / close-month wizard) and
 * `closeAccountingPeriod()` (accounting/periods) — funnel through this so a
 * month can never be closed from one page under different rules than the other,
 * and so every closed month has the snapshot the dashboard and P&L replay.
 */
export async function performMonthClose(
  period: string,
  userId: string,
  opts?: { notes?: string },
): Promise<{ error?: string; blockers?: string[] }> {
  if (!PERIOD_PATTERN.test(period)) {
    return { error: 'Period must be YYYY-MM' };
  }

  const { year, month } = getSASTParts();
  const currentPeriod = `${year}-${String(month + 1).padStart(2, '0')}`;
  if (period >= currentPeriod) {
    return { error: 'The current or future month cannot be closed until it has concluded.' };
  }

  const existing = await getSnapshotByPeriod(period);
  if (existing !== null) {
    return { error: 'Month already closed' };
  }

  try {
    const preClose = await evaluatePreCloseChecks(period);
    if (preClose.blockers.length > 0) {
      return {
        error: `Cannot close ${period}: ${preClose.blockers.join(' ')}`,
        blockers: preClose.blockers,
      };
    }

    const startExpr = "DATE_TRUNC('month', TIMESTAMP '" + period + "-01')";
    const endExpr = "DATE_TRUNC('month', TIMESTAMP '" + period + "-01') + INTERVAL '1 month'";
    const summary = await getFinancialSummaryForPeriod(startExpr, endExpr);
    await insertSnapshot(period, summary, { createdBy: userId, notes: opts?.notes });
    await closePeriod(period, userId);
    return {};
  } catch (err) {
    console.error(`Failed to close period ${period}:`, err);
    return { error: 'Failed to close accounting period.' };
  }
}
