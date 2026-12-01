import 'dotenv/config';
import { eq, sql } from 'drizzle-orm';
import { db } from './client';
import { snapshots } from './schema/index';

const GL_CUTOVER_PERIOD = '2026-03';
const PMG_SHARE_SUNSET_PERIOD = '2026-12';

/**
 * One-time, idempotent backfill for the `snapshots` table after migrating
 * `revenue` from cash receipts (`income`) to IFRS for SMEs Accrual Revenue
 * and adding the dedicated `cash_collected` column.
 *
 * Safe to re-run:
 * - `cash_collected` is always recomputed from `income` for the period.
 * - `revenue` is recomputed from posted GL revenue (`chart_accounts.type = 'revenue'`)
 *   for periods >= '2026-03', or from issued/paid/overdue/written_off `invoices`
 *   (`subtotal - COALESCE(discount_amount, 0)`) for periods < '2026-03'.
 * - `profit_pool` is recomputed as `revenue - expenses`.
 * - `pmg_share` is preserved for historical periods (< '2026-12') and zeroed for >= '2026-12'.
 *
 * Usage:
 *   bun run db:backfill-snapshots-accrual [--dry-run]
 */
async function main() {
  const dryRun = process.argv.includes('--dry-run');
  console.log(
    `[backfill-snapshots-accrual] Starting${dryRun ? ' (DRY RUN — no rows will be updated)' : ''}...`,
  );

  const existing = await db.select().from(snapshots);
  console.log(`[backfill-snapshots-accrual] Found ${existing.length} snapshot row(s).`);

  let updatedCount = 0;

  for (const row of existing) {
    const period = row.period;

    // 1. Cash Collected from `income`
    const cashRes = await db.execute(sql`
      SELECT COALESCE(SUM(amount), 0) AS total
      FROM income
      WHERE TO_CHAR(date::date, 'YYYY-MM') = ${period}
    `);
    const cashCollected = Number((cashRes.rows[0] as { total?: string } | undefined)?.total ?? 0);

    // 2. Accrual Revenue (post-cutover GL vs pre-cutover Zoho archive invoices)
    let accrualRevenue = 0;
    if (period >= GL_CUTOVER_PERIOD) {
      const glRevRes = await db.execute(sql`
        SELECT COALESCE(SUM(COALESCE(jl.credit::numeric, 0) - COALESCE(jl.debit::numeric, 0)), 0) AS total
        FROM journal_lines jl
        INNER JOIN journal_entries je ON je.id = jl.journal_entry_id
        INNER JOIN chart_accounts ca ON ca.id = jl.account_id
        WHERE je.status = 'posted'
          AND ca.type = 'revenue'
          AND TO_CHAR(je.entry_date::date, 'YYYY-MM') = ${period}
      `);
      accrualRevenue = Number((glRevRes.rows[0] as { total?: string } | undefined)?.total ?? 0);
    } else {
      const invRevRes = await db.execute(sql`
        SELECT COALESCE(SUM(subtotal::numeric - COALESCE(discount_amount::numeric, 0)), 0) AS total
        FROM invoices
        WHERE status IN ('issued', 'partially_paid', 'paid', 'overdue', 'written_off')
          AND TO_CHAR(invoice_date::date, 'YYYY-MM') = ${period}
      `);
      accrualRevenue = Number((invRevRes.rows[0] as { total?: string } | undefined)?.total ?? 0);
    }

    // 3. Recompute profit_pool = accrualRevenue - expenses
    const expenses = Number(row.expenses);
    const profitPool = accrualRevenue - expenses;

    // 4. Preserve historical pmg_share (< 2026-12), zero for >= 2026-12
    const nextPmgShare = period >= PMG_SHARE_SUNSET_PERIOD ? '0.00' : row.pmgShare;

    const nextRevenueStr = accrualRevenue.toFixed(2);
    const nextCashStr = cashCollected.toFixed(2);
    const nextProfitStr = profitPool.toFixed(2);

    const changed =
      row.revenue !== nextRevenueStr ||
      row.cashCollected !== nextCashStr ||
      row.profitPool !== nextProfitStr ||
      row.pmgShare !== nextPmgShare;

    console.log(
      `  [${period}] revenue: ${row.revenue} -> ${nextRevenueStr} | cash_collected: ${row.cashCollected} -> ${nextCashStr} | profit_pool: ${row.profitPool} -> ${nextProfitStr} | pmg_share: ${row.pmgShare} -> ${nextPmgShare}${changed ? '' : ' (unchanged)'}`,
    );

    if (changed && !dryRun) {
      await db
        .update(snapshots)
        .set({
          revenue: nextRevenueStr,
          cashCollected: nextCashStr,
          profitPool: nextProfitStr,
          pmgShare: nextPmgShare,
        })
        .where(eq(snapshots.id, row.id));
      updatedCount += 1;
    }
  }

  console.log(
    `[backfill-snapshots-accrual] Done. ${dryRun ? 'Would update' : 'Updated'} ${updatedCount} row(s).`,
  );
  process.exit(0);
}

main().catch((err) => {
  console.error('[backfill-snapshots-accrual] Failed:', err);
  process.exit(1);
});
