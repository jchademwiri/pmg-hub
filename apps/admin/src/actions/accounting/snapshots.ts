'use server';

import { z } from 'zod';
import { revalidatePath } from 'next/cache';
import crypto from 'node:crypto';
import {
  getSnapshotByPeriod,
  getFinancialSummaryForPeriod,
  insertSnapshot,
  deleteSnapshot,
  closePeriod,
  reopenPeriod,
  getTrialBalance,
} from '@pmg/db';
import { getSASTParts } from '@/lib/format';
import { getSessionOrRedirect } from '@/lib/auth';
import { hasSessionRole } from '@/lib/roles';
import { checkRateLimit, getClientIp } from '@/lib/rate-limit';
import { evaluatePreCloseChecks, executeAutoClosePreviousMonth } from '@/lib/accounting/pre-close';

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
    console.error('Failed to load period summary:', err);
    return { error: 'Failed to load period summary.' };
  }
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
  const session = await getSessionOrRedirect();
  if (!hasSessionRole(session, 'admin')) {
    return { error: 'Unauthorized: Admin role required to close accounting periods.' };
  }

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
    console.error('Failed to close month:', err);
    return { error: 'Failed to close accounting period.' };
  }
}

export async function reopenMonth(
  period: string,
  adminPassword: string,
): Promise<{ success?: boolean; error?: string }> {
  const session = await getSessionOrRedirect();
  if (!hasSessionRole(session, 'admin')) {
    return { error: 'Unauthorized: Admin role required to reopen accounting periods.' };
  }

  const parsed = periodSchema.safeParse(period);
  if (!parsed.success) {
    return { error: 'Period must be YYYY-MM' };
  }

  if (!adminPassword || typeof adminPassword !== 'string') {
    return { error: 'Admin password is required.' };
  }

  const ip = await getClientIp().catch(() => 'unknown');
  const limitRes = await checkRateLimit(`reopen-month:${session.user.id}:${ip}`, 5, '15 m');
  if (!limitRes.success) {
    return { error: 'Too many attempts. Please try again later.' };
  }

  const configuredPassword = process.env.ADMIN_ACTION_PASSWORD?.trim();
  if (!configuredPassword) {
    return { error: 'ADMIN_ACTION_PASSWORD is not configured on the server.' };
  }

  const expectedBuf = Buffer.from(configuredPassword);
  const actualBuf = Buffer.from(adminPassword);

  if (expectedBuf.length !== actualBuf.length || !crypto.timingSafeEqual(actualBuf, expectedBuf)) {
    return { error: 'Invalid admin password.' };
  }

  try {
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
    console.error('Failed to reopen month:', err);
    return {
      error:
        err instanceof Error && err.message.includes('permanently locked')
          ? err.message
          : 'Failed to reopen accounting period.',
    };
  }
}

const ACCOUNTS_RECEIVABLE_CODE = '1100';

export async function getSnapshotArSummary(
  period: string,
): Promise<{ invoiced: number; paid: number; arBalance: number } | { error: string }> {
  await getSessionOrRedirect();
  const parsed = periodSchema.safeParse(period);
  if (!parsed.success) return { error: 'Period must be YYYY-MM' };

  const [year, month] = period.split('-').map(Number);
  const monthEnd = new Date(Date.UTC(year!, month!, 0)).toISOString().slice(0, 10);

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
    console.error('Failed to get snapshot AR summary:', err);
    return { error: 'Failed to load AR summary.' };
  }
}

export async function autoClosePreviousMonthIfNeeded(): Promise<{
  closed: string[];
  skipped: Array<{ period: string; blockers: string[] }>;
}> {
  const session = await getSessionOrRedirect();
  if (!hasSessionRole(session, 'admin')) {
    return { closed: [], skipped: [] };
  }

  const result = await executeAutoClosePreviousMonth();
  if (result.closed.length > 0) {
    revalidatePath('/dashboard');
    revalidatePath('/insights/snapshots');
  }

  return result;
}
