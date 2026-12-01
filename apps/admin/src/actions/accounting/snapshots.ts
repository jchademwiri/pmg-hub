'use server';

import { z } from 'zod';
import { revalidatePath } from 'next/cache';
import crypto from 'node:crypto';
import {
  getSnapshotByPeriod,
  getFinancialSummaryForPeriod,
  insertSnapshot,
  deleteSnapshot,
  getUncategorizedExpensesCount,
  getDraftInvoicesCount,
  getPeriodTotals,
  closePeriod,
  reopenPeriod,
  getTrialBalance,
  getReconciliationForPeriod,
} from '@pmg/db';
import { getSASTParts } from '@/lib/format';
import { getSessionOrRedirect, requireRole } from '@/lib/auth';

const periodSchema = z.string().regex(/^\d{4}-\d{2}$/);

export async function getPeriodSummary(period: string): Promise<
  | {
      revenue: number;
      cashCollected: number;
      expenses: number;
      pmgShare: number;
      profitPool: number;
      collectionRate: number;
    }
  | { error: string }
> {
  await getSessionOrRedirect();
  const parsed = periodSchema.safeParse(period);
  if (!parsed.success) return { error: 'Period must be YYYY-MM' };
  try {
    const startExpr = "DATE_TRUNC('month', TIMESTAMP '" + period + "-01')";
    const endExpr = "DATE_TRUNC('month', TIMESTAMP '" + period + "-01') + INTERVAL '1 month'";
    return await getFinancialSummaryForPeriod(startExpr, endExpr);
  } catch (err) {
    return { error: (err as Error).message };
  }
}

function fiscalYearForPeriod(period: string): number {
  const [pYr, pMo] = period.split('-').map(Number);
  return pMo < 3 ? pYr - 1 : pYr;
}

async function evaluatePreCloseChecks(period: string) {
  const [uncategorizedExpenses, draftInvoices, totals, recon] = await Promise.all([
    getUncategorizedExpensesCount(period),
    getDraftInvoicesCount(fiscalYearForPeriod(period)),
    getPeriodTotals(period),
    getReconciliationForPeriod(period),
  ]);

  const blockers: string[] = [];
  if (!recon.isFullyReconciled) {
    blockers.push(
      recon.chequeRecord?.status === 'variance'
        ? 'Bank reconciliation has an unresolved variance.'
        : 'ISO 9001 Bank Reconciliation is not completed for this period.',
    );
  }
  if (uncategorizedExpenses > 0) {
    blockers.push(`${uncategorizedExpenses} uncategorized expense(s) remain.`);
  }
  if (draftInvoices > 0) {
    blockers.push(`${draftInvoices} draft invoice(s) remain.`);
  }
  if (totals.income === 0 && totals.expenses === 0) {
    blockers.push('No cash receipts or expenses recorded for this period.');
  }

  return {
    uncategorizedExpenses,
    draftInvoices,
    incomeTotal: totals.income,
    expenseTotal: totals.expenses,
    bankReconciled: recon.isFullyReconciled,
    bankChequeStatus: recon.chequeRecord?.status ?? 'missing',
    blockers,
  };
}

export async function runPreCloseChecks(period: string): Promise<{
  uncategorizedExpenses: number;
  draftInvoices: number;
  incomeTotal: number;
  expenseTotal: number;
  bankReconciled: boolean;
  bankChequeStatus: string;
}> {
  await getSessionOrRedirect();
  const res = await evaluatePreCloseChecks(period);
  return {
    uncategorizedExpenses: res.uncategorizedExpenses,
    draftInvoices: res.draftInvoices,
    incomeTotal: res.incomeTotal,
    expenseTotal: res.expenseTotal,
    bankReconciled: res.bankReconciled,
    bankChequeStatus: res.bankChequeStatus,
  };
}

export async function closeMonth(
  period: string,
  opts?: { notes?: string },
): Promise<{} | { error: string }> {
  const parsed = periodSchema.safeParse(period);
  if (!parsed.success) {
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
    const session = await getSessionOrRedirect();
    const preClose = await evaluatePreCloseChecks(period);
    if (preClose.blockers.length > 0) {
      return {
        error: `Cannot close ${period}: ${preClose.blockers.join(' ')}`,
      };
    }

    const startExpr = "DATE_TRUNC('month', TIMESTAMP '" + period + "-01')";
    const endExpr = "DATE_TRUNC('month', TIMESTAMP '" + period + "-01') + INTERVAL '1 month'";
    const summary = await getFinancialSummaryForPeriod(startExpr, endExpr);
    await insertSnapshot(period, summary, { createdBy: session.user.id, notes: opts?.notes });
    await closePeriod(period, session.user.id);
    revalidatePath('/dashboard');
    revalidatePath('/insights/snapshots');
    revalidatePath('/finance/projections');
    return {};
  } catch (err) {
    return { error: (err as Error).message };
  }
}

export async function reopenMonth(
  period: string,
  adminPassword: string,
): Promise<{ success?: boolean; error?: string }> {
  const parsed = periodSchema.safeParse(period);
  if (!parsed.success) {
    return { error: 'Period must be YYYY-MM' };
  }

  if (!adminPassword || typeof adminPassword !== 'string') {
    return { error: 'Admin password is required.' };
  }

  const configuredPassword = process.env.ADMIN_ACTION_PASSWORD;
  if (!configuredPassword) {
    return { error: 'ADMIN_ACTION_PASSWORD is not configured on the server.' };
  }
  const expectedBuf = Buffer.from(configuredPassword);
  const actualBuf = Buffer.from(adminPassword);

  if (expectedBuf.length !== actualBuf.length || !crypto.timingSafeEqual(actualBuf, expectedBuf)) {
    return { error: 'Invalid admin password.' };
  }

  try {
    const session = await getSessionOrRedirect();
    if (!requireRole(session, 'admin')) {
      return { error: 'Unauthorized: Admin role required to reopen accounting periods.' };
    }

    const existing = await getSnapshotByPeriod(period);
    if (!existing) {
      return { error: 'This month is not currently closed.' };
    }

    await reopenPeriod(period);
    await deleteSnapshot(period);

    revalidatePath('/dashboard');
    revalidatePath('/insights/snapshots');
    return { success: true };
  } catch (err) {
    return { error: (err as Error).message };
  }
}

const ACCOUNTS_RECEIVABLE_CODE = '1100';

/**
 * Invoiced/paid for the month (from that month's AR account movement) and the
 * true outstanding AR balance as of month-end (cumulative since inception,
 * via getTrialBalance with only an end date — no lower bound).
 */
export async function getSnapshotArSummary(
  period: string,
): Promise<{ invoiced: number; paid: number; arBalance: number } | { error: string }> {
  await getSessionOrRedirect();
  const parsed = periodSchema.safeParse(period);
  if (!parsed.success) return { error: 'Period must be YYYY-MM' };

  const [year, month] = period.split('-').map(Number);
  const monthEnd = new Date(Date.UTC(year, month, 0)).toISOString().slice(0, 10);

  try {
    const [monthRows, cumulativeRows] = await Promise.all([
      getTrialBalance(period),
      getTrialBalance(undefined, undefined, undefined, monthEnd),
    ]);
    const monthAr = monthRows.find((row) => row.accountCode === ACCOUNTS_RECEIVABLE_CODE);
    const cumulativeAr = cumulativeRows.find((row) => row.accountCode === ACCOUNTS_RECEIVABLE_CODE);
    return {
      invoiced: monthAr?.totalDebits ?? 0,
      paid: monthAr?.totalCredits ?? 0,
      arBalance: cumulativeAr?.balance ?? 0,
    };
  } catch (err) {
    return { error: (err as Error).message };
  }
}

export async function autoClosePreviousMonthIfNeeded(): Promise<void> {
  const { year, month, day } = getSASTParts();
  if (day < 5) return;

  const fyStartYear = month < 2 ? year - 1 : year;
  const prevDate = new Date(year, month - 1, 1);

  let cursor = new Date(fyStartYear, 2, 1); // Fiscal year start: March
  const end = new Date(prevDate.getFullYear(), prevDate.getMonth(), 1);

  let closedAny = false;
  while (cursor <= end) {
    const period = `${cursor.getFullYear()}-${String(cursor.getMonth() + 1).padStart(2, '0')}`;
    const existing = await getSnapshotByPeriod(period);
    if (existing === null) {
      try {
        // Respect the same pre-close blockers as manual close (including Bank Reconciliation).
        const preClose = await evaluatePreCloseChecks(period);
        if (preClose.blockers.length > 0) {
          cursor.setMonth(cursor.getMonth() + 1);
          continue;
        }

        const startExpr = "DATE_TRUNC('month', TIMESTAMP '" + period + "-01')";
        const endExpr = "DATE_TRUNC('month', TIMESTAMP '" + period + "-01') + INTERVAL '1 month'";
        const summary = await getFinancialSummaryForPeriod(startExpr, endExpr);
        await insertSnapshot(period, summary, { createdBy: 'system' });
        await closePeriod(period, 'system');
        closedAny = true;
      } catch {
        // Silent - individual auto-close failure should not break the cron job
      }
    }
    cursor.setMonth(cursor.getMonth() + 1);
  }

  if (closedAny) {
    revalidatePath('/dashboard');
    revalidatePath('/insights/snapshots');
  }
}
