import { db } from '../client';
import { divisions } from '../schema/index';
import { sql, eq, asc } from 'drizzle-orm';
import { GL_CUTOVER_DATE } from './accounting';
import { operatingExpensesSubquery } from './general';

export type DivisionRow = {
  id: string;
  name: string;
  isActive: boolean;
  /** Accrual revenue (posted GL revenue >= cutover, issued invoices net of discount < cutover) */
  totalRevenue: number;
  /** Cash receipts collected in `income` */
  totalCashCollected: number;
  /** Backwards-compatible alias for totalCashCollected */
  totalIncome: number;
  totalExpenses: number;
  netProfit: number;
  leadCount: number;
  paymentCount?: number;
  invoiceCount?: number;
};

function divisionAccrualRevenueSubquery() {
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
 * Returns all divisions as { id, name }[], sorted by name ascending.
 */
export async function getAllDivisions(): Promise<{ id: string; name: string }[]> {
  return db
    .select({ id: divisions.id, name: divisions.name })
    .from(divisions)
    .orderBy(asc(divisions.name));
}

/**
 * Returns all divisions with aggregated financial stats and lead count,
 * sorted by name ascending.
 */
export async function getDivisionsWithStats(): Promise<DivisionRow[]> {
  const result = await db.execute(sql`
    WITH accrual_rev AS (${divisionAccrualRevenueSubquery()}),
    opex AS (${operatingExpensesSubquery()})
    SELECT
      d.id,
      d.name,
      d.is_active                                  AS "isActive",
      COALESCE(r.total_revenue,  0)::numeric       AS "totalRevenue",
      COALESCE(i.total_income,   0)::numeric       AS "totalCashCollected",
      COALESCE(e.total_expenses, 0)::numeric       AS "totalExpenses",
      (COALESCE(r.total_revenue, 0) - COALESCE(e.total_expenses, 0))::numeric AS "netProfit",
      COALESCE(l.lead_count,     0)::integer       AS "leadCount",
      COALESCE(i.payment_count,  0)::integer       AS "paymentCount",
      COALESCE(inv.invoice_count, 0)::integer      AS "invoiceCount"
    FROM divisions d
    LEFT JOIN (
      SELECT division_id, SUM(amount) AS total_revenue
      FROM accrual_rev
      GROUP BY division_id
    ) r ON r.division_id = d.id
    LEFT JOIN (
      SELECT division_id, SUM(amount) AS total_income, COUNT(*) AS payment_count
      FROM income
      GROUP BY division_id
    ) i ON i.division_id = d.id
    LEFT JOIN (
      SELECT division_id, SUM(amount) AS total_expenses
      FROM opex
      GROUP BY division_id
    ) e ON e.division_id = d.id
    LEFT JOIN (
      SELECT division_id, COUNT(*) AS lead_count
      FROM leads
      GROUP BY division_id
    ) l ON l.division_id = d.id
    LEFT JOIN (
      SELECT division_id, COUNT(*) AS invoice_count
      FROM invoices
      WHERE status NOT IN ('draft', 'void')
      GROUP BY division_id
    ) inv ON inv.division_id = d.id
    ORDER BY d.name ASC
  `);

  return (
    result.rows as Array<{
      id: string;
      name: string;
      isActive: boolean;
      totalRevenue: string;
      totalCashCollected: string;
      totalExpenses: string;
      netProfit: string;
      leadCount: string;
      paymentCount: string;
      invoiceCount: string;
    }>
  ).map((row) => {
    const totalCashCollected = Number(row.totalCashCollected);
    return {
      id: row.id,
      name: row.name,
      isActive: row.isActive,
      totalRevenue: Number(row.totalRevenue),
      totalCashCollected,
      totalIncome: totalCashCollected,
      totalExpenses: Number(row.totalExpenses),
      netProfit: Number(row.netProfit),
      leadCount: Number(row.leadCount),
      paymentCount: Number(row.paymentCount),
      invoiceCount: Number(row.invoiceCount),
    };
  });
}

/**
 * Returns a single division with stats by id, or null if not found.
 */
export async function getDivisionWithStatsById(id: string): Promise<DivisionRow | null> {
  const result = await db.execute(sql`
    WITH accrual_rev AS (${divisionAccrualRevenueSubquery()}),
    opex AS (${operatingExpensesSubquery()})
    SELECT
      d.id,
      d.name,
      d.is_active                                  AS "isActive",
      COALESCE(r.total_revenue,  0)::numeric       AS "totalRevenue",
      COALESCE(i.total_income,   0)::numeric       AS "totalCashCollected",
      COALESCE(e.total_expenses, 0)::numeric       AS "totalExpenses",
      (COALESCE(r.total_revenue, 0) - COALESCE(e.total_expenses, 0))::numeric AS "netProfit",
      COALESCE(l.lead_count,     0)::integer       AS "leadCount",
      COALESCE(i.payment_count,  0)::integer       AS "paymentCount",
      COALESCE(inv.invoice_count, 0)::integer      AS "invoiceCount"
    FROM divisions d
    LEFT JOIN (
      SELECT division_id, SUM(amount) AS total_revenue
      FROM accrual_rev
      WHERE division_id = ${id}
      GROUP BY division_id
    ) r ON r.division_id = d.id
    LEFT JOIN (
      SELECT division_id, SUM(amount) AS total_income, COUNT(*) AS payment_count
      FROM income
      WHERE division_id = ${id}
      GROUP BY division_id
    ) i ON i.division_id = d.id
    LEFT JOIN (
      SELECT division_id, SUM(amount) AS total_expenses
      FROM opex
      WHERE division_id = ${id}
      GROUP BY division_id
    ) e ON e.division_id = d.id
    LEFT JOIN (
      SELECT division_id, COUNT(*) AS lead_count
      FROM leads
      WHERE division_id = ${id}
      GROUP BY division_id
    ) l ON l.division_id = d.id
    LEFT JOIN (
      SELECT division_id, COUNT(*) AS invoice_count
      FROM invoices
      WHERE division_id = ${id} AND status NOT IN ('draft', 'void')
      GROUP BY division_id
    ) inv ON inv.division_id = d.id
    WHERE d.id = ${id}
  `);

  const row = result.rows[0] as
    | {
        id: string;
        name: string;
        isActive: boolean;
        totalRevenue: string;
        totalCashCollected: string;
        totalExpenses: string;
        netProfit: string;
        leadCount: string;
        paymentCount: string;
        invoiceCount: string;
      }
    | undefined;

  if (!row) return null;

  const totalCashCollected = Number(row.totalCashCollected);
  return {
    id: row.id,
    name: row.name,
    isActive: row.isActive,
    totalRevenue: Number(row.totalRevenue),
    totalCashCollected,
    totalIncome: totalCashCollected,
    totalExpenses: Number(row.totalExpenses),
    netProfit: Number(row.netProfit),
    leadCount: Number(row.leadCount),
    paymentCount: Number(row.paymentCount),
    invoiceCount: Number(row.invoiceCount),
  };
}

/**
 * Sets isActive to the given value for the division with the given id.
 */
export async function setDivisionActive(id: string, isActive: boolean): Promise<void> {
  await db.update(divisions).set({ isActive, updatedAt: new Date() }).where(eq(divisions.id, id));
}

/**
 * Returns monthly accrual revenue per division for the last N months.
 * Used by the interactive division area chart.
 */
export async function getDivisionRevenueSeries(
  months: number,
): Promise<{ month: string; divisionName: string; total: number }[]> {
  const result = await db.execute(sql`
    WITH accrual_rev AS (${divisionAccrualRevenueSubquery()})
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

/**
 * Returns accrual revenue per division for the current month only.
 */
export async function getDivisionRevenueCurrentMonth(): Promise<
  { month: string; divisionName: string; total: number }[]
> {
  const result = await db.execute(sql`
    WITH accrual_rev AS (${divisionAccrualRevenueSubquery()})
    SELECT
      TO_CHAR(r.dt, 'YYYY-MM') AS month,
      d.name AS "divisionName",
      COALESCE(SUM(r.amount), 0) AS total
    FROM accrual_rev r
    INNER JOIN divisions d ON d.id = r.division_id
    WHERE r.dt >= DATE_TRUNC('month', timezone('Africa/Johannesburg', now()))::date
      AND r.dt < (DATE_TRUNC('month', timezone('Africa/Johannesburg', now())) + INTERVAL '1 month')::date
    GROUP BY TO_CHAR(r.dt, 'YYYY-MM'), d.name
    ORDER BY d.name ASC
  `);
  return (result.rows as { month: string; divisionName: string; total: string }[]).map((r) => ({
    month: r.month,
    divisionName: r.divisionName,
    total: Number(r.total),
  }));
}

/**
 * Returns accrual revenue per division for the previous month only.
 */
export async function getDivisionRevenuePreviousMonth(): Promise<
  { month: string; divisionName: string; total: number }[]
> {
  const result = await db.execute(sql`
    WITH accrual_rev AS (${divisionAccrualRevenueSubquery()})
    SELECT
      TO_CHAR(r.dt, 'YYYY-MM') AS month,
      d.name AS "divisionName",
      COALESCE(SUM(r.amount), 0) AS total
    FROM accrual_rev r
    INNER JOIN divisions d ON d.id = r.division_id
    WHERE r.dt >= (DATE_TRUNC('month', timezone('Africa/Johannesburg', now())) - INTERVAL '1 month')::date
      AND r.dt < DATE_TRUNC('month', timezone('Africa/Johannesburg', now()))::date
    GROUP BY TO_CHAR(r.dt, 'YYYY-MM'), d.name
    ORDER BY d.name ASC
  `);
  return (result.rows as { month: string; divisionName: string; total: string }[]).map((r) => ({
    month: r.month,
    divisionName: r.divisionName,
    total: Number(r.total),
  }));
}

/**
 * Returns accrual revenue per division for year-to-date.
 */
export async function getDivisionRevenueYTD(): Promise<
  { month: string; divisionName: string; total: number }[]
> {
  const result = await db.execute(sql`
    WITH accrual_rev AS (${divisionAccrualRevenueSubquery()})
    SELECT
      TO_CHAR(r.dt, 'YYYY-MM') AS month,
      d.name AS "divisionName",
      COALESCE(SUM(r.amount), 0) AS total
    FROM accrual_rev r
    INNER JOIN divisions d ON d.id = r.division_id
    WHERE r.dt >= (DATE_TRUNC('year', timezone('Africa/Johannesburg', now()) - INTERVAL '2 months') + INTERVAL '2 months')::date
    GROUP BY TO_CHAR(r.dt, 'YYYY-MM'), d.name
    ORDER BY TO_CHAR(r.dt, 'YYYY-MM') ASC, d.name ASC
  `);
  return (result.rows as { month: string; divisionName: string; total: string }[]).map((r) => ({
    month: r.month,
    divisionName: r.divisionName,
    total: Number(r.total),
  }));
}
