import { db } from '../client';
import {
  income,
  expenses,
  leads,
  divisions,
  clients,
  ledger,
  type AllocationType,
} from '../schema/index';
import { sql, eq, and, desc, asc } from 'drizzle-orm';
import type { ActiveRates } from './distribution-settings';
import { GL_CUTOVER_DATE, resolvePeriodDateRange } from './accounting';

export type PeriodSummary = {
  /** Accrual Revenue (posted GL revenue >= cutover, issued invoices net of discount/VAT < cutover) */
  revenue: number;
  /** Cash receipts collected in `income` */
  cashCollected: number;
  /** Operating Expenses (posted GL OpEx excl. 5120/5160 >= cutover, `expenses` excl. director salary < cutover) */
  expenses: number;
  /** Deprecated: always 0 going forward */
  pmgShare: number;
  /** Accrual Operating Profit (revenue - expenses) */
  profitPool: number;
  /** Collection Rate % = accrualRevenue > 0 ? Math.min(100, (cashCollected / accrualRevenue) * 100) : 0 */
  collectionRate: number;
  /** Posted 5120 Director Remuneration for the period (from GL, separate from OpEx) */
  directorRemuneration?: number;
};

const EXCLUDE_SYNTHETIC_CREDIT_SQL = sql`COALESCE(${income.description}, '') NOT LIKE 'Credit applied to%'`;

/**
 * Hybrid Accrual Revenue UNION ALL subquery:
 * - Post-cutover (>= GL_CUTOVER_DATE): posted GL journal lines for chart_accounts.type = 'revenue'
 * - Pre-cutover (< GL_CUTOVER_DATE): Zoho archive invoices (subtotal - discount_amount)
 */
function accrualRevenueSubquery() {
  return sql`
    SELECT
      je.entry_date::date AS dt,
      je.division_id AS division_id,
      (COALESCE(jl.credit::numeric, 0) - COALESCE(jl.debit::numeric, 0)) AS amount
    FROM journal_lines jl
    INNER JOIN journal_entries je ON je.id = jl.journal_entry_id
    INNER JOIN chart_accounts ca ON ca.id = jl.account_id
    WHERE je.status = 'posted'
      AND ca.type = 'revenue'
      AND je.entry_date::date >= ${GL_CUTOVER_DATE}::date
    UNION ALL
    SELECT
      inv.invoice_date::date AS dt,
      inv.division_id AS division_id,
      (inv.subtotal::numeric - COALESCE(inv.discount_amount::numeric, 0)) AS amount
    FROM invoices inv
    WHERE inv.status IN ('issued', 'partially_paid', 'paid', 'overdue', 'written_off')
      AND inv.invoice_date::date < ${GL_CUTOVER_DATE}::date
  `;
}

/**
 * Labels for GL-only postings that never have an operational `expenses` row:
 * bad-debt write-offs post from billing/invoices and depreciation posts from the
 * annual run, so there is no category to inherit. These are the labels the rest
 * of the UI already uses for those lines (e.g. the division "Bad Debt" metric).
 */
const GL_ONLY_EXPENSE_LABELS: Record<string, string> = {
  '5150': 'Bad Debt',
  '5170': 'Depreciation',
};

const GL_ONLY_EXPENSE_LABEL_CASE = sql.join(
  Object.entries(GL_ONLY_EXPENSE_LABELS).map(([code, label]) => sql`WHEN ${code} THEN ${label}`),
  sql` `,
);

/**
 * Hybrid Operating Expenses UNION ALL subquery:
 * - Post-cutover (>= GL_CUTOVER_DATE): posted GL expense lines excluding 5120 (Director Rem) & 5160 (Income Tax)
 * - Pre-cutover (< GL_CUTOVER_DATE): `expenses` table excluding 'director salary'
 *
 * `label` carries the operational expense category for both halves so category
 * breakdowns can share this single source of truth instead of re-deriving the
 * predicates. Post-cutover GL lines resolve the label from the `expenses` row
 * that created the journal entry (via journal_entries.source_id), which keeps
 * the operational category names the reports already use — chart accounts are
 * many-to-one (e.g. 5110 "Bank Charges" and 5140 "Miscellaneous Expense" each
 * absorb several operational categories).
 *
 * The join deliberately keys on `source_table` alone rather than
 * `source_module = 'expense'`: entries posted before that module convention was
 * standardised (and any future caller that uses another module name) still
 * point at the right `expenses` row, so their operational category survives.
 */
export function operatingExpensesSubquery() {
  return sql`
    SELECT
      je.entry_date::date AS dt,
      je.division_id AS division_id,
      (COALESCE(jl.debit::numeric, 0) - COALESCE(jl.credit::numeric, 0)) AS amount,
      COALESCE(
        NULLIF(TRIM(src_expense.category), ''),
        CASE ca.code ${GL_ONLY_EXPENSE_LABEL_CASE} ELSE ca.name END
      ) AS label
    FROM journal_lines jl
    INNER JOIN journal_entries je ON je.id = jl.journal_entry_id
    INNER JOIN chart_accounts ca ON ca.id = jl.account_id
    LEFT JOIN expenses src_expense
      ON je.source_table = 'expenses'
     AND src_expense.id  = je.source_id
    WHERE je.status = 'posted'
      AND ca.type = 'expense'
      AND ca.code NOT IN ('5120', '5160')
      AND je.entry_date::date >= ${GL_CUTOVER_DATE}::date
    UNION ALL
    SELECT
      e.date::date AS dt,
      e.division_id AS division_id,
      e.amount::numeric AS amount,
      COALESCE(NULLIF(TRIM(e.category), ''), 'Uncategorized') AS label
    FROM expenses e
    WHERE LOWER(COALESCE(e.category, '')) <> 'director salary'
      AND e.date::date < ${GL_CUTOVER_DATE}::date
  `;
}

export async function getTotalRevenue(period?: string): Promise<number> {
  const { startDate, endDate } = resolvePeriodDateRange(period);
  const whereClause =
    startDate && endDate
      ? sql`WHERE dt >= ${startDate}::date AND dt <= ${endDate}::date`
      : startDate
        ? sql`WHERE dt >= ${startDate}::date`
        : endDate
          ? sql`WHERE dt <= ${endDate}::date`
          : sql``;
  const result = await db.execute(sql`
    WITH accrual_rev AS (${accrualRevenueSubquery()})
    SELECT COALESCE(SUM(amount), 0) AS total
    FROM accrual_rev
    ${whereClause}
  `);
  return Number((result.rows[0] as { total?: string } | undefined)?.total ?? 0);
}

export async function getTotalCashCollected(period?: string): Promise<number> {
  const { startDate, endDate } = resolvePeriodDateRange(period);
  const dateCond =
    startDate && endDate
      ? sql`date::date >= ${startDate}::date AND date::date <= ${endDate}::date`
      : startDate
        ? sql`date::date >= ${startDate}::date`
        : endDate
          ? sql`date::date <= ${endDate}::date`
          : null;
  const whereClause = dateCond
    ? sql`WHERE ${dateCond} AND COALESCE(description, '') NOT LIKE 'Credit applied to%'`
    : sql`WHERE COALESCE(description, '') NOT LIKE 'Credit applied to%'`;
  const result = await db.execute(sql`
    SELECT COALESCE(SUM(amount), 0) AS total
    FROM income
    ${whereClause}
  `);
  return Number((result.rows[0] as { total?: string } | undefined)?.total ?? 0);
}

export async function getTotalExpenses(period?: string): Promise<number> {
  const { startDate, endDate } = resolvePeriodDateRange(period);
  const whereClause =
    startDate && endDate
      ? sql`WHERE dt >= ${startDate}::date AND dt <= ${endDate}::date`
      : startDate
        ? sql`WHERE dt >= ${startDate}::date`
        : endDate
          ? sql`WHERE dt <= ${endDate}::date`
          : sql``;
  const result = await db.execute(sql`
    WITH opex AS (${operatingExpensesSubquery()})
    SELECT COALESCE(SUM(amount), 0) AS total
    FROM opex
    ${whereClause}
  `);
  return Number((result.rows[0] as { total?: string } | undefined)?.total ?? 0);
}

export async function getRevenueByDivision(
  period?: string,
): Promise<{ divisionId: string; divisionName: string; total: number }[]> {
  const { startDate, endDate } = resolvePeriodDateRange(period);
  const whereClause =
    startDate && endDate
      ? sql`WHERE r.dt >= ${startDate}::date AND r.dt <= ${endDate}::date`
      : startDate
        ? sql`WHERE r.dt >= ${startDate}::date`
        : endDate
          ? sql`WHERE r.dt <= ${endDate}::date`
          : sql``;
  const result = await db.execute(sql`
    WITH accrual_rev AS (${accrualRevenueSubquery()})
    SELECT
      d.id AS "divisionId",
      d.name AS "divisionName",
      COALESCE(SUM(r.amount), 0) AS total
    FROM accrual_rev r
    INNER JOIN divisions d ON d.id = r.division_id
    ${whereClause}
    GROUP BY d.id, d.name
    ORDER BY SUM(r.amount) DESC
  `);
  return (result.rows as { divisionId: string; divisionName: string; total: string }[]).map(
    (row) => ({
      divisionId: row.divisionId,
      divisionName: row.divisionName,
      total: Number(row.total),
    }),
  );
}

export async function getCashCollectedByDivision(
  period?: string,
): Promise<{ divisionId: string; divisionName: string; total: number }[]> {
  const { startDate, endDate } = resolvePeriodDateRange(period);
  const dateCond =
    startDate && endDate
      ? sql`i.date::date >= ${startDate}::date AND i.date::date <= ${endDate}::date`
      : startDate
        ? sql`i.date::date >= ${startDate}::date`
        : endDate
          ? sql`i.date::date <= ${endDate}::date`
          : null;
  const whereClause = dateCond
    ? sql`WHERE ${dateCond} AND COALESCE(i.description, '') NOT LIKE 'Credit applied to%'`
    : sql`WHERE COALESCE(i.description, '') NOT LIKE 'Credit applied to%'`;
  const result = await db.execute(sql`
    SELECT
      d.id AS "divisionId",
      d.name AS "divisionName",
      COALESCE(SUM(i.amount), 0) AS total
    FROM income i
    INNER JOIN divisions d ON d.id = i.division_id
    ${whereClause}
    GROUP BY d.id, d.name
    ORDER BY SUM(i.amount) DESC
  `);
  return (result.rows as { divisionId: string; divisionName: string; total: string }[]).map(
    (row) => ({
      divisionId: row.divisionId,
      divisionName: row.divisionName,
      total: Number(row.total),
    }),
  );
}

export async function getExpensesByDivision(): Promise<
  { divisionId: string; divisionName: string; total: number }[]
> {
  // Scope to the current South African fiscal year (March 1 – Feb 28/29) and use
  // the same GL-first source as getCurrentMonthSummary()/getMonthlyFinancials()
  // so the Dashboard expense breakdown cannot disagree with total OpEx.
  const result = await db.execute(sql`
    WITH opex AS (${operatingExpensesSubquery()})
    SELECT
      d.id AS "divisionId",
      d.name AS "divisionName",
      COALESCE(SUM(o.amount), 0) AS total
    FROM opex o
    INNER JOIN divisions d ON d.id = o.division_id
    WHERE EXTRACT(YEAR FROM (o.dt - INTERVAL '2 months'))::int
        = EXTRACT(YEAR FROM (timezone('Africa/Johannesburg', now()) - INTERVAL '2 months'))::int
    GROUP BY d.id, d.name
    ORDER BY SUM(o.amount) DESC
  `);
  return (result.rows as { divisionId: string; divisionName: string; total: string }[]).map(
    (row) => ({
      divisionId: row.divisionId,
      divisionName: row.divisionName,
      total: Number(row.total),
    }),
  );
}

export async function getMonthlyRevenueByDivision(
  months = 6,
): Promise<{ month: string; divisionName: string; total: number }[]> {
  const result = await db.execute(sql`
    WITH accrual_rev AS (${accrualRevenueSubquery()})
    SELECT
      TO_CHAR(r.dt, 'YYYY-MM') AS month,
      d.name AS "divisionName",
      COALESCE(SUM(r.amount), 0) AS total
    FROM accrual_rev r
    INNER JOIN divisions d ON d.id = r.division_id
    WHERE r.dt >= DATE_TRUNC('month', timezone('Africa/Johannesburg', now())) - INTERVAL '${sql.raw(String(months - 1))} months'
    GROUP BY TO_CHAR(r.dt, 'YYYY-MM'), d.name
    ORDER BY TO_CHAR(r.dt, 'YYYY-MM') ASC, d.name ASC
  `);
  return (result.rows as { month: string; divisionName: string; total: string }[]).map((r) => ({
    month: r.month,
    divisionName: r.divisionName,
    total: Number(r.total),
  }));
}

export async function getMonthlyFinancials(): Promise<
  { month: string; revenue: number; expenses: number }[]
> {
  const result = await db.execute(sql`
    WITH accrual_rev AS (${accrualRevenueSubquery()}),
    opex AS (${operatingExpensesSubquery()}),
    rev AS (
      SELECT TO_CHAR(dt, 'YYYY-MM') AS month, COALESCE(SUM(amount), 0) AS revenue
      FROM accrual_rev
      WHERE EXTRACT(YEAR FROM (dt - INTERVAL '2 months'))::int = EXTRACT(YEAR FROM (timezone('Africa/Johannesburg', now()) - INTERVAL '2 months'))::int
      GROUP BY TO_CHAR(dt, 'YYYY-MM')
    ),
    exp AS (
      SELECT TO_CHAR(dt, 'YYYY-MM') AS month, COALESCE(SUM(amount), 0) AS expenses
      FROM opex
      WHERE EXTRACT(YEAR FROM (dt - INTERVAL '2 months'))::int = EXTRACT(YEAR FROM (timezone('Africa/Johannesburg', now()) - INTERVAL '2 months'))::int
      GROUP BY TO_CHAR(dt, 'YYYY-MM')
    )
    SELECT COALESCE(rev.month, exp.month) AS month,
           COALESCE(rev.revenue, 0) AS revenue,
           COALESCE(exp.expenses, 0) AS expenses
    FROM rev FULL OUTER JOIN exp ON rev.month = exp.month
    ORDER BY month ASC
  `);
  return (result.rows as { month: string; revenue: string; expenses: string }[]).map((r) => ({
    month: r.month,
    revenue: Number(r.revenue),
    expenses: Number(r.expenses),
  }));
}

export async function getLeadsByStatus(): Promise<{ status: string; count: number }[]> {
  const result: { status: string; count: string }[] = await db
    .select({ status: leads.status, count: sql<string>`COUNT(*)` })
    .from(leads)
    .groupBy(leads.status)
    .orderBy(desc(sql`COUNT(*)`));
  return result.map((row) => ({ status: row.status, count: Number(row.count) }));
}

export async function getMoMSnapshot(): Promise<{
  currentRevenue: number;
  previousRevenue: number;
  currentExpenses: number;
  previousExpenses: number;
}> {
  const result = await db.execute(sql`
    WITH accrual_rev AS (${accrualRevenueSubquery()})
    SELECT
      COALESCE(SUM(CASE WHEN dt >= DATE_TRUNC('month', timezone('Africa/Johannesburg', now()))::date
                         AND dt <  (DATE_TRUNC('month', timezone('Africa/Johannesburg', now())) + INTERVAL '1 month')::date
                         THEN amount END), 0) AS current_revenue,
      COALESCE(SUM(CASE WHEN dt >= (DATE_TRUNC('month', timezone('Africa/Johannesburg', now())) - INTERVAL '1 month')::date
                         AND dt <  DATE_TRUNC('month', timezone('Africa/Johannesburg', now()))::date
                         THEN amount END), 0) AS previous_revenue
    FROM accrual_rev
  `);
  const expResult = await db.execute(sql`
    WITH opex AS (${operatingExpensesSubquery()})
    SELECT
      COALESCE(SUM(CASE WHEN dt >= DATE_TRUNC('month', timezone('Africa/Johannesburg', now()))::date
                         AND dt <  (DATE_TRUNC('month', timezone('Africa/Johannesburg', now())) + INTERVAL '1 month')::date
                         THEN amount END), 0) AS current_expenses,
      COALESCE(SUM(CASE WHEN dt >= (DATE_TRUNC('month', timezone('Africa/Johannesburg', now())) - INTERVAL '1 month')::date
                         AND dt <  DATE_TRUNC('month', timezone('Africa/Johannesburg', now()))::date
                         THEN amount END), 0) AS previous_expenses
    FROM opex
  `);
  const inc = result.rows[0] as { current_revenue: string; previous_revenue: string };
  const exp = expResult.rows[0] as { current_expenses: string; previous_expenses: string };
  return {
    currentRevenue: Number(inc.current_revenue),
    previousRevenue: Number(inc.previous_revenue),
    currentExpenses: Number(exp.current_expenses),
    previousExpenses: Number(exp.previous_expenses),
  };
}

export async function getFinancialSummaryForPeriod(
  startExpr: string,
  endExpr: string,
  _rates?: ActiveRates,
): Promise<PeriodSummary> {
  const [revResult, cashResult, expResult, dirRemResult] = await Promise.all([
    db.execute(sql`
      WITH accrual_rev AS (${accrualRevenueSubquery()})
      SELECT COALESCE(SUM(amount), 0) AS total
      FROM accrual_rev
      WHERE dt >= (${sql.raw(startExpr)})::date AND dt < (${sql.raw(endExpr)})::date
    `),
    db.execute(sql`
      SELECT COALESCE(SUM(amount), 0) AS total
      FROM income
      WHERE date::date >= (${sql.raw(startExpr)})::date AND date::date < (${sql.raw(endExpr)})::date
        AND COALESCE(description, '') NOT LIKE 'Credit applied to%'
    `),
    db.execute(sql`
      WITH opex AS (${operatingExpensesSubquery()})
      SELECT COALESCE(SUM(amount), 0) AS total
      FROM opex
      WHERE dt >= (${sql.raw(startExpr)})::date AND dt < (${sql.raw(endExpr)})::date
    `),
    db
      .execute(
        sql`
        SELECT COALESCE(SUM(COALESCE(jl.debit::numeric, 0) - COALESCE(jl.credit::numeric, 0)), 0) AS total
        FROM journal_lines jl
        INNER JOIN journal_entries je ON je.id = jl.journal_entry_id
        INNER JOIN chart_accounts ca ON ca.id = jl.account_id
        WHERE je.status = 'posted'
          AND ca.code = '5120'
          AND je.entry_date::date >= (${sql.raw(startExpr)})::date
          AND je.entry_date::date < (${sql.raw(endExpr)})::date
      `,
      )
      .catch(() => ({ rows: [{ total: '0' }] })),
  ]);

  const revenue = Number((revResult.rows[0] as { total?: string } | undefined)?.total ?? 0);
  const cashCollected = Number((cashResult.rows[0] as { total?: string } | undefined)?.total ?? 0);
  const expTotal = Number((expResult.rows[0] as { total?: string } | undefined)?.total ?? 0);
  const directorRemuneration = Number(
    (dirRemResult.rows[0] as { total?: string } | undefined)?.total ?? '0',
  );
  const profitPool = revenue - expTotal;
  const collectionRate = revenue > 0 ? Math.min(100, (cashCollected / revenue) * 100) : 0;

  return {
    revenue,
    cashCollected,
    expenses: expTotal,
    pmgShare: 0,
    profitPool,
    collectionRate,
    directorRemuneration,
  };
}

/** Current month summary */
export async function getCurrentMonthSummary(): Promise<PeriodSummary> {
  return getFinancialSummaryForPeriod(
    "DATE_TRUNC('month', timezone('Africa/Johannesburg', now()))",
    "DATE_TRUNC('month', timezone('Africa/Johannesburg', now())) + INTERVAL '1 month'",
  );
}

/** Previous month summary */
export async function getPreviousMonthSummary(): Promise<PeriodSummary> {
  return getFinancialSummaryForPeriod(
    "DATE_TRUNC('month', timezone('Africa/Johannesburg', now())) - INTERVAL '1 month'",
    "DATE_TRUNC('month', timezone('Africa/Johannesburg', now()))",
  );
}

/** Year-to-date summary (Mar 1 → now) */
export async function getYTDSummary(): Promise<PeriodSummary> {
  return getFinancialSummaryForPeriod(
    "DATE_TRUNC('year', timezone('Africa/Johannesburg', now()) - INTERVAL '2 months') + INTERVAL '2 months'",
    "timezone('Africa/Johannesburg', now()) + INTERVAL '1 day'",
  );
}

/** Same Mar 1–month-day range but for the previous year */
export async function getPreviousYearYTDSummary(): Promise<PeriodSummary> {
  return getFinancialSummaryForPeriod(
    "DATE_TRUNC('year', timezone('Africa/Johannesburg', now()) - INTERVAL '2 months') - INTERVAL '1 year' + INTERVAL '2 months'",
    "timezone('Africa/Johannesburg', now()) - INTERVAL '1 year' + INTERVAL '1 day'",
  );
}

/**
/**
 * Returns total expenses grouped by category for the given financial year,
 * ordered by total descending.
 */
export async function getExpensesByCategoryForYear(
  year: number,
): Promise<{ category: string; total: number }[]> {
  // Every row is labelled by its operational expense category (post-cutover rows
  // resolve it from the originating `expenses` row, with the chart-account name
  // only as a fallback), so the breakdown describes the exact same GL-first
  // totals used by the P&L and Dashboard without renaming categories.
  const result = await db.execute(sql`
    WITH opex AS (${operatingExpensesSubquery()})
    SELECT label AS category, COALESCE(SUM(amount), 0) AS total
    FROM opex
    WHERE EXTRACT(YEAR FROM (dt - INTERVAL '2 months'))::int = ${Number(year)}
    GROUP BY label
    ORDER BY SUM(amount) DESC
  `);
  return (result.rows as { category: string; total: string }[]).map((r) => ({
    category: r.category,
    total: Number(r.total),
  }));
}

/**
 * Returns the union of distinct financial years from income.date,
 * expenses.date, and invoice dates, sorted descending.
 */
export async function getDistinctYears(): Promise<number[]> {
  const result = await db.execute(sql`
    SELECT year FROM (
      SELECT DISTINCT EXTRACT(YEAR FROM (date::date - INTERVAL '2 months'))::integer AS year FROM income
      UNION
      SELECT DISTINCT EXTRACT(YEAR FROM (date::date - INTERVAL '2 months'))::integer AS year FROM expenses
      UNION
      SELECT DISTINCT EXTRACT(YEAR FROM (invoice_date::date - INTERVAL '2 months'))::integer AS year FROM invoices
    ) combined
    ORDER BY year DESC
  `);
  return (result.rows as { year: number }[]).map((r) => Number(r.year));
}

/**
 * Returns monthly revenue and expenses for the given financial year,
 * ordered by month ascending. month format is 'YYYY-MM'.
 */
export async function getMonthlyFinancialsForYear(
  year: number,
): Promise<{ month: string; revenue: number; expenses: number }[]> {
  // GL-first (hybrid pre/post GL_CUTOVER_DATE) so the YTD chart agrees with
  // getCurrentMonthSummary(), getMonthlyFinancials() and the P&L report.
  const result = await db.execute(sql`
    WITH accrual_rev AS (${accrualRevenueSubquery()}),
    opex AS (${operatingExpensesSubquery()}),
    rev AS (
      SELECT TO_CHAR(dt, 'YYYY-MM') AS month, COALESCE(SUM(amount), 0) AS revenue
      FROM accrual_rev
      WHERE EXTRACT(YEAR FROM (dt - INTERVAL '2 months'))::int = ${Number(year)}
      GROUP BY TO_CHAR(dt, 'YYYY-MM')
    ),
    exp AS (
      SELECT TO_CHAR(dt, 'YYYY-MM') AS month, COALESCE(SUM(amount), 0) AS expenses
      FROM opex
      WHERE EXTRACT(YEAR FROM (dt - INTERVAL '2 months'))::int = ${Number(year)}
      GROUP BY TO_CHAR(dt, 'YYYY-MM')
    )
    SELECT COALESCE(rev.month, exp.month) AS month,
           COALESCE(rev.revenue, 0) AS revenue,
           COALESCE(exp.expenses, 0) AS expenses
    FROM rev FULL OUTER JOIN exp ON rev.month = exp.month
    ORDER BY 1 ASC
  `);
  return (result.rows as { month: string; revenue: string; expenses: string }[]).map((r) => ({
    month: r.month,
    revenue: Number(r.revenue),
    expenses: Number(r.expenses),
  }));
}

/**
 * Returns monthly received income and client-facing invoice totals for the
 * given financial year, ordered by month ascending. Month format is 'YYYY-MM'.
 */
export async function getMonthlyRevenueVsInvoicedForYear(
  year: number,
): Promise<{ month: string; received: number; invoiced: number }[]> {
  const result = await db.execute(sql`
    WITH received AS (
      SELECT TO_CHAR(date::date, 'YYYY-MM') AS month, COALESCE(SUM(amount), 0) AS received
      FROM income
      WHERE EXTRACT(YEAR FROM (date::date - INTERVAL '2 months'))::int = ${Number(year)}
      GROUP BY TO_CHAR(date::date, 'YYYY-MM')
    ),
    invoiced AS (
      SELECT TO_CHAR(invoice_date::date, 'YYYY-MM') AS month, COALESCE(SUM(total), 0) AS invoiced
      FROM invoices
      WHERE EXTRACT(YEAR FROM (invoice_date::date - INTERVAL '2 months'))::int = ${Number(year)}
        AND status IN ('issued', 'partially_paid', 'paid', 'overdue', 'written_off')
      GROUP BY TO_CHAR(invoice_date::date, 'YYYY-MM')
    )
    SELECT COALESCE(received.month, invoiced.month) AS month,
           COALESCE(received.received, 0) AS received,
           COALESCE(invoiced.invoiced, 0) AS invoiced
    FROM received FULL OUTER JOIN invoiced ON received.month = invoiced.month
    ORDER BY 1 ASC
  `);
  return (result.rows as { month: string; received: string; invoiced: string }[]).map((r) => ({
    month: r.month,
    received: Number(r.received),
    invoiced: Number(r.invoiced),
  }));
}

/**
 * Returns the cumulative outstanding Accounts Receivable balance as of each
 * month-end in the given financial year, ordered by month ascending.
 * Month format is 'YYYY-MM'. Unlike `getMonthlyRevenueVsInvoicedForYear`
 * (which returns per-month flows), this is a running balance built up across
 * the months within the fiscal year: it starts at 0 in March and grows/shrinks
 * as that year's invoices are billed and collected. Invoices are scoped to
 * the same financial year as `getMonthlyRevenueVsInvoicedForYear`'s "invoiced"
 * series, so all three chart metrics (Cash Receipts, Revenue, AR) stay
 * consistently scoped to "this fiscal year" rather than mixing in prior-year
 * carryover for AR alone.
 */
export async function getMonthlyARBalanceForYear(
  year: number,
): Promise<{ month: string; ar: number }[]> {
  const result = await db.execute(sql`
    WITH month_ends AS (
      SELECT (gs + INTERVAL '1 month' - INTERVAL '1 day')::date AS month_end
      FROM generate_series(
        make_date(${Number(year)}, 3, 1),
        make_date(${Number(year)} + 1, 2, 1),
        INTERVAL '1 month'
      ) AS gs
    ),
    invoice_base AS (
      SELECT id, invoice_date::date AS invoice_date, total::numeric AS total
      FROM invoices
      -- 'paid' is deliberately excluded, unlike the "invoiced" (Revenue) status set —
      -- a fully paid invoice can still carry a stray credit note applied after the
      -- fact, which would otherwise show up here as a negative balance and wash out
      -- real outstanding AR from other invoices. Matches getAgingReport's status set.
      WHERE status IN ('issued', 'partially_paid', 'overdue')
        AND invoice_date::date <= (make_date(${Number(year)} + 1, 3, 1) - INTERVAL '1 day')::date
    )
    SELECT
      TO_CHAR(me.month_end, 'YYYY-MM') AS month,
      COALESCE(SUM(
        CASE WHEN ib.invoice_date <= me.month_end THEN
          ib.total
          - COALESCE((
              SELECT SUM(pa.amount) FROM payment_allocations pa
              JOIN income inc ON inc.id = pa.income_id
              WHERE pa.invoice_id = ib.id AND inc.date::date <= me.month_end
            ), 0)
          - COALESCE((
              SELECT SUM(ca.amount) FROM credit_applications ca
              WHERE ca.invoice_id = ib.id AND ca.applied_at::date <= me.month_end
            ), 0)
        ELSE 0 END
      ), 0) AS ar
    FROM month_ends me
    CROSS JOIN invoice_base ib
    GROUP BY me.month_end
    ORDER BY me.month_end
  `);
  return (result.rows as { month: string; ar: string }[]).map((r) => ({
    month: r.month,
    ar: Number(r.ar),
  }));
}

/**
 * Pre-close integrity check: count expenses with no category for a given period.
 */
export async function getUncategorizedExpensesCount(period: string): Promise<number> {
  const result = await db
    .select({ count: sql<number>`COUNT(*)::int` })
    .from(expenses)
    .where(
      sql`TO_CHAR(${expenses.date}, 'YYYY-MM') = ${period} AND (${expenses.category} IS NULL OR ${expenses.category} = '')`,
    );
  return result[0]?.count ?? 0;
}

/**
 * Pre-close integrity check: count draft invoices for a given fiscal year.
 */
export async function getDraftInvoicesCount(year: number): Promise<number> {
  const result = await db.execute(sql`
    SELECT COUNT(*)::int AS count FROM invoices
    WHERE status = 'draft'
    AND EXTRACT(YEAR FROM (invoice_date::date - INTERVAL '2 months'))::int = ${Number(year)}
  `);
  return (result.rows[0] as { count: number })?.count ?? 0;
}

/**
 * Pre-close integrity check: return total income and total expenses for a period.
 * Used for variance check between revenue and expense entries.
 */
export async function getPeriodTotals(
  period: string,
): Promise<{ income: number; expenses: number }> {
  const incResult = await db
    .select({ total: sql<string>`COALESCE(SUM(${income.amount}), '0')` })
    .from(income)
    .where(and(sql`TO_CHAR(${income.date}, 'YYYY-MM') = ${period}`, EXCLUDE_SYNTHETIC_CREDIT_SQL));
  const expResult = await db
    .select({ total: sql<string>`COALESCE(SUM(${expenses.amount}), '0')` })
    .from(expenses)
    .where(sql`TO_CHAR(${expenses.date}, 'YYYY-MM') = ${period}`);
  return {
    income: Number(incResult[0]?.total ?? 0),
    expenses: Number(expResult[0]?.total ?? 0),
  };
}

/**
 * Returns individual income rows for a specific YYYY-MM period,
 * joined with division and client names.
 */
export async function getIncomeByPeriod(period: string): Promise<
  {
    date: string;
    divisionName: string;
    clientName: string;
    description: string | null;
    amount: number;
  }[]
> {
  const result = await db
    .select({
      date: sql<string>`${income.date}::text`,
      divisionName: divisions.name,
      clientName: clients.businessName,
      description: income.description,
      amount: income.amount,
    })
    .from(income)
    .innerJoin(divisions, eq(income.divisionId, divisions.id))
    .leftJoin(clients, eq(income.clientId, clients.id))
    .where(sql`TO_CHAR(${income.date}, 'YYYY-MM') = ${period}`)
    .orderBy(desc(income.date));
  return result.map((r) => ({
    date: r.date,
    divisionName: r.divisionName,
    clientName: r.clientName ?? '—',
    description: r.description,
    amount: Number(r.amount),
  }));
}

/**
 * Returns individual expense rows for a specific YYYY-MM period,
 * joined with division and client names.
 */
export async function getExpensesByPeriod(period: string): Promise<
  {
    date: string;
    divisionName: string;
    category: string;
    clientName: string;
    description: string | null;
    amount: number;
  }[]
> {
  const result = await db
    .select({
      date: sql<string>`${expenses.date}::text`,
      divisionName: divisions.name,
      category: expenses.category,
      clientName: clients.businessName,
      description: expenses.description,
      amount: expenses.amount,
    })
    .from(expenses)
    .innerJoin(divisions, eq(expenses.divisionId, divisions.id))
    .leftJoin(clients, eq(expenses.clientId, clients.id))
    .where(sql`TO_CHAR(${expenses.date}, 'YYYY-MM') = ${period}`)
    .orderBy(desc(expenses.date));
  return result.map((r) => ({
    date: r.date,
    divisionName: r.divisionName,
    category: r.category,
    clientName: r.clientName ?? '—',
    description: r.description,
    amount: Number(r.amount),
  }));
}

/**
 * Returns ledger entries for a specific period (YYYY-MM) and optional allocation type.
 */
export async function getLedgerEntriesByPeriod(
  period: string,
  allocationType?: AllocationType,
): Promise<{
  total: number;
  entries: { date: string; description: string | null; amount: number; entryType: string }[];
}> {
  const conditions = [sql`TO_CHAR(${ledger.date}, 'YYYY-MM') = ${period}`];
  if (allocationType) {
    conditions.push(eq(ledger.allocationType, allocationType));
  }
  const result = await db
    .select({
      date: sql<string>`${ledger.date}::text`,
      description: ledger.description,
      amount: ledger.amount,
      entryType: ledger.entryType,
    })
    .from(ledger)
    .where(and(...conditions))
    .orderBy(desc(ledger.date));
  const entries = result.map((r) => ({
    date: r.date,
    description: r.description,
    amount: Number(r.amount),
    entryType: r.entryType,
  }));
  return { total: entries.reduce((sum, e) => sum + e.amount, 0), entries };
}

/**
 * Returns monthly revenue per division for the given financial year,
 * ordered by month ascending then division name ascending.
 */
export async function getMonthlyRevenueByDivisionForYear(
  year: number,
): Promise<{ month: string; divisionName: string; total: number }[]> {
  const result = await db.execute(sql`
    WITH accrual_rev AS (${accrualRevenueSubquery()})
    SELECT
      TO_CHAR(r.dt, 'YYYY-MM') AS month,
      d.name AS "divisionName",
      COALESCE(SUM(r.amount), 0) AS total
    FROM accrual_rev r
    INNER JOIN divisions d ON d.id = r.division_id
    WHERE EXTRACT(YEAR FROM (r.dt - INTERVAL '2 months'))::int = ${Number(year)}
    GROUP BY TO_CHAR(r.dt, 'YYYY-MM'), d.name
    ORDER BY TO_CHAR(r.dt, 'YYYY-MM') ASC, d.name ASC
  `);
  return (result.rows as { month: string; divisionName: string; total: string }[]).map((r) => ({
    month: r.month,
    divisionName: r.divisionName,
    total: Number(r.total),
  }));
}
