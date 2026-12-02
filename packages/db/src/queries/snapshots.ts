import { db } from '../client';
import { snapshots } from '../schema/index';
import { getFinancialSummaryForPeriod, type PeriodSummary } from './general';
import { eq, desc, sql } from 'drizzle-orm';

export type SnapshotRow = {
  id: string;
  period: string;
  revenue: string;
  cashCollected: string;
  invoicedRevenue?: string;
  income?: string;
  expenses: string;
  pmgShare: string;
  profitPool: string;
  createdBy: string | null;
  status: string;
  notes: string | null;
  closedAt: Date;
  createdAt: Date;
};

/**
 * Returns all snapshot rows ordered by period descending.
 */
export async function getAllSnapshots(): Promise<SnapshotRow[]> {
  const rows = await db.select().from(snapshots).orderBy(desc(snapshots.period));
  return rows.map((row) => ({
    ...row,
    cashCollected: row.cashCollected ?? '0.00',
    invoicedRevenue: row.revenue,
    income: row.cashCollected ?? '0.00',
  }));
}

/**
 * Returns all snapshot rows including any unclosed months up to and including
 * the current month (marked with status: 'open'), ordered by period descending.
 */
export async function getAllSnapshotsWithOpenMonths(): Promise<SnapshotRow[]> {
  const closedSnapshots = await db.select().from(snapshots).orderBy(desc(snapshots.period));

  const now = new Date();
  const sastDate = new Date(now.toLocaleString('en-US', { timeZone: 'Africa/Johannesburg' }));
  const currentPeriod = `${sastDate.getFullYear()}-${String(sastDate.getMonth() + 1).padStart(2, '0')}`;

  const closedPeriods = new Set(closedSnapshots.map((s) => s.period));
  const openPeriods: string[] = [];

  // Determine fiscal year start period (March of current fiscal year)
  const cYr = sastDate.getFullYear();
  const cMo = sastDate.getMonth() + 1;
  const fyStartYear = cMo < 3 ? cYr - 1 : cYr;
  const fyStartPeriod = `${fyStartYear}-03`;

  // Start from either fyStartPeriod or the earliest closed snapshot (whichever is earlier)
  let earliestPeriod = fyStartPeriod;
  if (closedSnapshots.length > 0) {
    const oldestClosed = closedSnapshots[closedSnapshots.length - 1]!.period;
    if (oldestClosed < earliestPeriod) {
      earliestPeriod = oldestClosed;
    }
  }

  // Iterate month by month from earliestPeriod to currentPeriod
  const [yInit = 0, mInit = 1] = earliestPeriod.split('-').map(Number);
  let y = yInit;
  let m = mInit;
  while (true) {
    const p = `${y}-${String(m).padStart(2, '0')}`;
    if (p > currentPeriod) break;
    if (!closedPeriods.has(p)) {
      openPeriods.push(p);
    }
    m += 1;
    if (m > 12) {
      m = 1;
      y += 1;
    }
  }

  const openRows: SnapshotRow[] = await Promise.all(
    openPeriods.map(async (period) => {
      const startExpr = `DATE_TRUNC('month', TIMESTAMP '${period}-01')`;
      const endExpr = `DATE_TRUNC('month', TIMESTAMP '${period}-01') + INTERVAL '1 month'`;
      const summary = await getFinancialSummaryForPeriod(startExpr, endExpr);
      const revStr = summary.revenue.toFixed(2);
      const cashStr = summary.cashCollected.toFixed(2);
      return {
        id: `open-${period}`,
        period,
        revenue: revStr,
        cashCollected: cashStr,
        invoicedRevenue: revStr,
        income: cashStr,
        expenses: summary.expenses.toFixed(2),
        pmgShare: '0.00',
        profitPool: summary.profitPool.toFixed(2),
        createdBy: null,
        status: 'open',
        notes: null,
        closedAt: new Date(),
        createdAt: new Date(),
      };
    }),
  );

  const normalizedClosed: SnapshotRow[] = closedSnapshots.map((row) => ({
    ...row,
    cashCollected: row.cashCollected ?? '0.00',
    invoicedRevenue: row.revenue,
    income: row.cashCollected ?? '0.00',
  }));

  const all = [...openRows, ...normalizedClosed];
  all.sort((a, b) => b.period.localeCompare(a.period));
  return all;
}

/**
 * Returns the snapshot for the given period, or null if none exists.
 */
export async function getSnapshotByPeriod(period: string): Promise<SnapshotRow | null> {
  const result = await db.select().from(snapshots).where(eq(snapshots.period, period));
  if (!result[0]) return null;
  const row = result[0];
  return {
    ...row,
    cashCollected: row.cashCollected ?? '0.00',
    invoicedRevenue: row.revenue,
    income: row.cashCollected ?? '0.00',
  };
}

/**
 * Inserts a new snapshot row and returns the inserted row.
 */
export async function insertSnapshot(
  period: string,
  summary: PeriodSummary,
  opts?: { createdBy?: string; notes?: string },
): Promise<SnapshotRow> {
  const cashCollected = summary.cashCollected ?? 0;
  const rows = await db
    .insert(snapshots)
    .values({
      period,
      revenue: summary.revenue.toFixed(2),
      cashCollected: cashCollected.toFixed(2),
      expenses: summary.expenses.toFixed(2),
      pmgShare: '0.00',
      profitPool: summary.profitPool.toFixed(2),
      createdBy: opts?.createdBy ?? null,
      notes: opts?.notes ?? null,
    })
    .returning();
  const row = rows[0]!;
  return {
    ...row,
    cashCollected: row.cashCollected ?? cashCollected.toFixed(2),
    invoicedRevenue: row.revenue,
    income: row.cashCollected ?? cashCollected.toFixed(2),
  };
}

/**
 * Returns true if a snapshot already exists for the given period.
 */
export async function isPeriodLocked(period: string): Promise<boolean> {
  const result = await db
    .select({ id: snapshots.id })
    .from(snapshots)
    .where(eq(snapshots.period, period))
    .limit(1);
  return result.length > 0;
}

/**
 * Deletes a snapshot row for the given period.
 */
export async function deleteSnapshot(period: string): Promise<void> {
  await db.delete(snapshots).where(eq(snapshots.period, period));
}
