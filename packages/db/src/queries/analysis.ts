import { sql, eq, and, gte, lt, desc, inArray } from 'drizzle-orm';
import { db } from '../client';
import { invoices, income, quotations, divisions, clients, expenses } from '../schema';
import { GL_CUTOVER_DATE } from './accounting';

function analysisAccrualRevenueSubquery() {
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

function analysisOperatingExpensesSubquery() {
  return sql`
    SELECT
      je.entry_date::date AS dt,
      je.division_id AS division_id,
      (COALESCE(jl.debit::numeric, 0) - COALESCE(jl.credit::numeric, 0)) AS amount
    FROM journal_lines jl
    INNER JOIN journal_entries je ON je.id = jl.journal_entry_id
    INNER JOIN chart_accounts ca ON ca.id = jl.account_id
    WHERE je.status = 'posted'
      AND ca.type = 'expense'
      AND ca.code NOT IN ('5120', '5160')
      AND je.entry_date::date >= ${GL_CUTOVER_DATE}::date
    UNION ALL
    SELECT
      e.date::date AS dt,
      e.division_id AS division_id,
      e.amount::numeric AS amount
    FROM expenses e
    WHERE LOWER(COALESCE(e.category, '')) <> 'director salary'
      AND e.date::date < ${GL_CUTOVER_DATE}::date
  `;
}

function getFinancialYearRange(year: number) {
  return {
    start: `${year}-03-01`,
    end: `${year + 1}-03-01`, // Use < end instead of <=
  };
}

function getYTDRange(year: number, currentDateStr: string) {
  // currentDateStr is YYYY-MM-DD
  const currentMonth = parseInt(currentDateStr.slice(5, 7), 10);
  const currentDay = parseInt(currentDateStr.slice(8, 10), 10);

  // Create an end date for the target year that matches the month and day
  let endMonth = currentMonth;
  let endDay = currentDay;
  let targetEndYear = year;

  // If the current date is Jan or Feb, it falls into the NEXT calendar year of the FY
  if (currentMonth < 3) {
    targetEndYear = year + 1;
  }

  // Handle leap year Feb 29 edge cases
  if (endMonth === 2 && endDay === 29) {
    const isLeapYear =
      (targetEndYear % 4 === 0 && targetEndYear % 100 !== 0) || targetEndYear % 400 === 0;
    if (!isLeapYear) endDay = 28;
  }

  const endMonthStr = String(endMonth).padStart(2, '0');
  const endDayStr = String(endDay).padStart(2, '0');

  return {
    start: `${year}-03-01`,
    end: `${targetEndYear}-${endMonthStr}-${endDayStr}`, // inclusive
  };
}

export async function getAnalysisOverview(year: number, currentDateStr: string) {
  const currentFY = getFinancialYearRange(year);

  const currentYTD = getYTDRange(year, currentDateStr);
  const priorYTD = getYTDRange(year - 1, currentDateStr);

  // 1. Current & Prior YTD Accrual Revenue, Cash Collected, and Operating Expenses
  const [currentYtdRevRes, priorYtdRevRes, currentYtdCashRes, priorYtdCashRes, currentYtdExpRes] =
    await Promise.all([
      db.execute(sql`
      WITH accrual_rev AS (${analysisAccrualRevenueSubquery()})
      SELECT COALESCE(SUM(amount), 0) AS total
      FROM accrual_rev
      WHERE dt >= ${currentYTD.start}::date AND dt <= ${currentYTD.end}::date
    `),
      db.execute(sql`
      WITH accrual_rev AS (${analysisAccrualRevenueSubquery()})
      SELECT COALESCE(SUM(amount), 0) AS total
      FROM accrual_rev
      WHERE dt >= ${priorYTD.start}::date AND dt <= ${priorYTD.end}::date
    `),
      db.execute(sql`
      SELECT COALESCE(SUM(amount), 0) AS total
      FROM income
      WHERE date::date >= ${currentYTD.start}::date AND date::date <= ${currentYTD.end}::date
    `),
      db.execute(sql`
      SELECT COALESCE(SUM(amount), 0) AS total
      FROM income
      WHERE date::date >= ${priorYTD.start}::date AND date::date <= ${priorYTD.end}::date
    `),
      db.execute(sql`
      WITH opex AS (${analysisOperatingExpensesSubquery()})
      SELECT COALESCE(SUM(amount), 0) AS total
      FROM opex
      WHERE dt >= ${currentYTD.start}::date AND dt <= ${currentYTD.end}::date
    `),
    ]);

  const currentYtdAmount = Number(
    (currentYtdRevRes.rows[0] as { total?: string } | undefined)?.total ?? 0,
  );
  const priorYtdAmount = Number(
    (priorYtdRevRes.rows[0] as { total?: string } | undefined)?.total ?? 0,
  );
  const currentYtdCash = Number(
    (currentYtdCashRes.rows[0] as { total?: string } | undefined)?.total ?? 0,
  );
  const priorYtdCash = Number(
    (priorYtdCashRes.rows[0] as { total?: string } | undefined)?.total ?? 0,
  );
  const currentYtdExpenses = Number(
    (currentYtdExpRes.rows[0] as { total?: string } | undefined)?.total ?? 0,
  );
  const currentYtdOperatingProfit = currentYtdAmount - currentYtdExpenses;
  const currentYtdCollectionRate =
    currentYtdAmount > 0 ? Math.min(100, (currentYtdCash / currentYtdAmount) * 100) : 0;
  const currentYtdOperatingMargin =
    currentYtdAmount > 0 ? (currentYtdOperatingProfit / currentYtdAmount) * 100 : 0;

  let yoyGrowth = 0;
  if (priorYtdAmount > 0) {
    yoyGrowth = ((currentYtdAmount - priorYtdAmount) / priorYtdAmount) * 100;
  } else if (currentYtdAmount > 0) {
    yoyGrowth = 100; // 100% growth if prior was 0 and current > 0
  }

  // 3. Average Invoice Size & Transaction Size (Month over Month & FY)
  const cYr = parseInt(currentDateStr.slice(0, 4), 10);
  const cMo = parseInt(currentDateStr.slice(5, 7), 10);
  const activeFY = cMo < 3 ? cYr - 1 : cYr;

  let targetYr: number;
  let targetMo: number;

  if (year === activeFY) {
    targetYr = cYr;
    targetMo = cMo;
  } else if (year < activeFY) {
    targetYr = year + 1;
    targetMo = 2;
  } else {
    targetYr = year;
    targetMo = 3;
  }

  const curMonthStart = `${targetYr}-${String(targetMo).padStart(2, '0')}-01`;
  let nextMo = targetMo + 1;
  let nextYr = targetYr;
  if (nextMo > 12) {
    nextMo = 1;
    nextYr += 1;
  }
  const curMonthEnd = `${nextYr}-${String(nextMo).padStart(2, '0')}-01`;

  let prevMo = targetMo - 1;
  let prevYr = targetYr;
  if (prevMo < 1) {
    prevMo = 12;
    prevYr -= 1;
  }
  const prevMonthStart = `${prevYr}-${String(prevMo).padStart(2, '0')}-01`;
  const prevMonthEnd = curMonthStart;

  // Full FY Invoices
  const [currentInvoices] = await db
    .select({
      sum: sql<number>`coalesce(sum(${invoices.total}), 0)`,
      count: sql<number>`count(${invoices.id})`,
    })
    .from(invoices)
    .where(
      and(
        gte(invoices.invoiceDate, currentFY.start),
        lt(invoices.invoiceDate, currentFY.end),
        inArray(invoices.status, ['issued', 'partially_paid', 'paid', 'overdue', 'written_off']),
      ),
    );

  // Current Month Invoices
  const [curMonthInvoices] = await db
    .select({
      sum: sql<number>`coalesce(sum(${invoices.total}), 0)`,
      count: sql<number>`count(${invoices.id})`,
    })
    .from(invoices)
    .where(
      and(
        gte(invoices.invoiceDate, curMonthStart),
        lt(invoices.invoiceDate, curMonthEnd),
        inArray(invoices.status, ['issued', 'partially_paid', 'paid', 'overdue', 'written_off']),
      ),
    );

  // Prior Month Invoices
  const [prevMonthInvoices] = await db
    .select({
      sum: sql<number>`coalesce(sum(${invoices.total}), 0)`,
      count: sql<number>`count(${invoices.id})`,
    })
    .from(invoices)
    .where(
      and(
        gte(invoices.invoiceDate, prevMonthStart),
        lt(invoices.invoiceDate, prevMonthEnd),
        inArray(invoices.status, ['issued', 'partially_paid', 'paid', 'overdue', 'written_off']),
      ),
    );

  const currentAvgInvoice =
    currentInvoices && currentInvoices.count > 0
      ? Number(currentInvoices.sum) / Number(currentInvoices.count)
      : 0;
  const prevAvgInvoice =
    prevMonthInvoices && prevMonthInvoices.count > 0
      ? Number(prevMonthInvoices.sum) / Number(prevMonthInvoices.count)
      : 0;
  const curAvgInvoice =
    curMonthInvoices && curMonthInvoices.count > 0
      ? Number(curMonthInvoices.sum) / Number(curMonthInvoices.count)
      : currentAvgInvoice;

  let invoiceMomGrowth = 0;
  if (prevAvgInvoice > 0) {
    invoiceMomGrowth = ((curAvgInvoice - prevAvgInvoice) / prevAvgInvoice) * 100;
  } else if (curAvgInvoice > 0) {
    invoiceMomGrowth = 100;
  }

  // Full FY Cash Receipts (Average Transaction Size)
  const [currentIncome] = await db
    .select({
      sum: sql<number>`coalesce(sum(${income.amount}), 0)`,
      count: sql<number>`count(${income.id})`,
    })
    .from(income)
    .where(and(gte(income.date, currentFY.start), lt(income.date, currentFY.end)));

  // Current Month Cash Receipts
  const [curMonthIncome] = await db
    .select({
      sum: sql<number>`coalesce(sum(${income.amount}), 0)`,
      count: sql<number>`count(${income.id})`,
    })
    .from(income)
    .where(and(gte(income.date, curMonthStart), lt(income.date, curMonthEnd)));

  // Prior Month Cash Receipts
  const [prevMonthIncome] = await db
    .select({
      sum: sql<number>`coalesce(sum(${income.amount}), 0)`,
      count: sql<number>`count(${income.id})`,
    })
    .from(income)
    .where(and(gte(income.date, prevMonthStart), lt(income.date, prevMonthEnd)));

  const currentAvgTransaction =
    currentIncome && currentIncome.count > 0
      ? Number(currentIncome.sum) / Number(currentIncome.count)
      : 0;
  const prevAvgTransaction =
    prevMonthIncome && prevMonthIncome.count > 0
      ? Number(prevMonthIncome.sum) / Number(prevMonthIncome.count)
      : 0;
  const curAvgTransaction =
    curMonthIncome && curMonthIncome.count > 0
      ? Number(curMonthIncome.sum) / Number(curMonthIncome.count)
      : currentAvgTransaction;

  let transactionMomGrowth = 0;
  if (prevAvgTransaction > 0) {
    transactionMomGrowth = ((curAvgTransaction - prevAvgTransaction) / prevAvgTransaction) * 100;
  } else if (curAvgTransaction > 0) {
    transactionMomGrowth = 100;
  }

  // 4. Pipeline Valuations
  // Outstanding AR: issued, partially_paid, overdue
  const [ar] = await db
    .select({
      totalInvoiced: sql<number>`coalesce(sum(${invoices.total}), 0)`,
      totalWrittenOff: sql<number>`coalesce(sum(${invoices.writeOffAmount}), 0)`,
    })
    .from(invoices)
    .where(inArray(invoices.status, ['issued', 'partially_paid', 'overdue']));

  const [arAllocations] = await db
    .select({ totalAllocated: sql<number>`coalesce(sum(amount), 0)` })
    .from(sql`payment_allocations pa`)
    .innerJoin(invoices, sql`pa.invoice_id = ${invoices.id}`)
    .where(inArray(invoices.status, ['issued', 'partially_paid', 'overdue']));

  const outstandingAR = Math.max(
    0,
    Number(ar?.totalInvoiced || 0) -
      Number(arAllocations?.totalAllocated || 0) -
      Number(ar?.totalWrittenOff || 0),
  );

  const [sentQuotes] = await db
    .select({ sum: sql<number>`coalesce(sum(${quotations.total}), 0)` })
    .from(quotations)
    .where(eq(quotations.status, 'sent'));

  const [acceptedQuotes] = await db
    .select({ sum: sql<number>`coalesce(sum(${quotations.total}), 0)` })
    .from(quotations)
    .where(eq(quotations.status, 'accepted'));

  const pendingQuotesVal = Number(sentQuotes?.sum || 0);
  const acceptedQuotesVal = Number(acceptedQuotes?.sum || 0);

  // Pipeline potential strictly counts Outstanding AR + Accepted Quotes as requested
  const pipelinePotential = outstandingAR + acceptedQuotesVal;

  return {
    ytd: {
      currentRevenue: currentYtdAmount,
      priorRevenue: priorYtdAmount,
      growthRatePercent: yoyGrowth,
      currentCashCollected: currentYtdCash,
      priorCashCollected: priorYtdCash,
      collectionRate: currentYtdCollectionRate,
      currentExpenses: currentYtdExpenses,
      operatingProfit: currentYtdOperatingProfit,
      operatingMarginPercent: currentYtdOperatingMargin,
    },
    averages: {
      currentAvgInvoice: curAvgInvoice,
      priorAvgInvoice: prevAvgInvoice,
      invoiceMomGrowth,
      currentAvgTransaction: curAvgTransaction,
      priorAvgTransaction: prevAvgTransaction,
      transactionMomGrowth,
    },
    pipeline: {
      outstandingAR,
      pendingQuotes: pendingQuotesVal,
      acceptedQuotes: acceptedQuotesVal,
      totalPotential: pipelinePotential,
    },
  };
}

export async function getDivisionQuotesMetrics(year: number) {
  const currentFY = getFinancialYearRange(year);

  // Aggregate Accrual Revenue by division
  const revenueByDivRes = await db.execute(sql`
    WITH accrual_rev AS (${analysisAccrualRevenueSubquery()})
    SELECT division_id AS "divisionId", COALESCE(SUM(amount), 0) AS "totalRevenue"
    FROM accrual_rev
    WHERE dt >= ${currentFY.start}::date AND dt < ${currentFY.end}::date
    GROUP BY division_id
  `);
  const revenueByDiv = revenueByDivRes.rows as Array<{ divisionId: string; totalRevenue: string }>;

  // Aggregate Cash Collected by division
  const cashByDiv = await db
    .select({
      divisionId: income.divisionId,
      totalCashCollected: sql<number>`coalesce(sum(${income.amount}), 0)`,
    })
    .from(income)
    .where(and(gte(income.date, currentFY.start), lt(income.date, currentFY.end)))
    .groupBy(income.divisionId);

  // Aggregate Invoices by division
  const invoicesByDiv = await db
    .select({
      divisionId: invoices.divisionId,
      totalInvoiced: sql<number>`coalesce(sum(${invoices.total}), 0)`,
    })
    .from(invoices)
    .where(and(gte(invoices.invoiceDate, currentFY.start), lt(invoices.invoiceDate, currentFY.end)))
    .groupBy(invoices.divisionId);

  // Aggregate Quotes by division
  const quotesByDiv = await db
    .select({
      divisionId: quotations.divisionId,
      totalQuoteValue: sql<number>`coalesce(sum(${quotations.total}), 0)`,
      totalCount: sql<number>`count(${quotations.id})`,
      wonCount: sql<number>`sum(case when ${quotations.status} in ('accepted', 'converted') then 1 else 0 end)`,
    })
    .from(quotations)
    .where(and(gte(quotations.quoteDate, currentFY.start), lt(quotations.quoteDate, currentFY.end)))
    .groupBy(quotations.divisionId);

  // Fetch all divisions
  const allDivisions = await db.select().from(divisions).where(eq(divisions.isActive, true));

  return allDivisions.map((div) => {
    const rev = revenueByDiv.find((x) => x.divisionId === div.id);
    const cash = cashByDiv.find((x) => x.divisionId === div.id);
    const q = quotesByDiv.find((x) => x.divisionId === div.id);
    const inv = invoicesByDiv.find((x) => x.divisionId === div.id);

    const totalCount = Number(q?.totalCount || 0);
    const wonCount = Number(q?.wonCount || 0);
    const conversionRate = totalCount > 0 ? (wonCount / totalCount) * 100 : 0;
    const totalRevenue = Number(rev?.totalRevenue || 0);
    const totalCashCollected = Number(cash?.totalCashCollected || 0);

    return {
      id: div.id,
      name: div.name,
      totalRevenue,
      totalCashCollected,
      totalIncome: totalRevenue,
      totalInvoiced: Number(inv?.totalInvoiced || 0),
      totalQuoteValue: Number(q?.totalQuoteValue || 0),
      quoteCount: totalCount,
      wonCount: wonCount,
      conversionRate,
    };
  });
}

export async function getThreeYearYoYComparison(currentYear: number) {
  const years = [currentYear, currentYear - 1, currentYear - 2];

  const results = await Promise.all(
    years.map(async (y) => {
      const fy = getFinancialYearRange(y);

      const [revRes, cashRes, expRes, inv, quo] = await Promise.all([
        db.execute(sql`
          WITH accrual_rev AS (${analysisAccrualRevenueSubquery()})
          SELECT COALESCE(SUM(amount), 0) AS sum
          FROM accrual_rev
          WHERE dt >= ${fy.start}::date AND dt < ${fy.end}::date
        `),
        db
          .select({
            sum: sql<number>`coalesce(sum(${income.amount}), 0)`,
            count: sql<number>`count(${income.id})`,
          })
          .from(income)
          .where(and(gte(income.date, fy.start), lt(income.date, fy.end))),
        db.execute(sql`
          WITH opex AS (${analysisOperatingExpensesSubquery()})
          SELECT COALESCE(SUM(amount), 0) AS sum
          FROM opex
          WHERE dt >= ${fy.start}::date AND dt < ${fy.end}::date
        `),
        db
          .select({
            sum: sql<number>`coalesce(sum(${invoices.total}), 0)`,
            count: sql<number>`count(${invoices.id})`,
          })
          .from(invoices)
          .where(
            and(
              gte(invoices.invoiceDate, fy.start),
              lt(invoices.invoiceDate, fy.end),
              inArray(invoices.status, [
                'issued',
                'partially_paid',
                'paid',
                'overdue',
                'written_off',
              ]),
            ),
          ),
        db
          .select({
            count: sql<number>`count(${quotations.id})`,
            wonCount: sql<number>`sum(case when ${quotations.status} in ('accepted', 'converted') then 1 else 0 end)`,
          })
          .from(quotations)
          .where(and(gte(quotations.quoteDate, fy.start), lt(quotations.quoteDate, fy.end))),
      ]);

      const totalRevenue = Number((revRes.rows[0] as { sum?: string } | undefined)?.sum ?? 0);
      const totalCashCollected = Number(cashRes[0]?.sum || 0);
      const cashCount = Number(cashRes[0]?.count || 0);
      const totalExpenses = Number((expRes.rows[0] as { sum?: string } | undefined)?.sum ?? 0);
      const totalInvoiced = Number(inv[0]?.sum || 0);
      const invCount = Number(inv[0]?.count || 0);
      const countQuotes = Number(quo[0]?.count || 0);
      const wonQuotes = Number(quo[0]?.wonCount || 0);

      return {
        year: y,
        totalRevenue,
        totalCashCollected,
        totalIncome: totalRevenue,
        totalExpenses,
        netProfit: totalRevenue - totalExpenses,
        totalInvoiced,
        averageInvoice: invCount > 0 ? totalInvoiced / invCount : 0,
        averageTransaction: cashCount > 0 ? totalCashCollected / cashCount : 0,
        quotesIssued: countQuotes,
        quoteConversionRate: countQuotes > 0 ? (wonQuotes / countQuotes) * 100 : 0,
      };
    }),
  );

  return results;
}

const THREE_YEAR_MONTH_NAMES = [
  'Mar',
  'Apr',
  'May',
  'Jun',
  'Jul',
  'Aug',
  'Sep',
  'Oct',
  'Nov',
  'Dec',
  'Jan',
  'Feb',
];

function buildThreeYearMonthlyGrid(
  currentYear: number,
  rows: Array<{ dt: string; amount: string | number }>,
) {
  const results = THREE_YEAR_MONTH_NAMES.map((m, idx) => ({
    month: m,
    monthIndex: idx + 3 > 12 ? idx + 3 - 12 : idx + 3, // 3 to 12, then 1, 2
    [currentYear]: 0,
    [currentYear - 1]: 0,
    [currentYear - 2]: 0,
  }));

  for (const row of rows) {
    const dtStr = String(row.dt);
    const yr = parseInt(dtStr.slice(0, 4), 10);
    const mo = parseInt(dtStr.slice(5, 7), 10);
    const amount = Number(row.amount);

    const fy = mo < 3 ? yr - 1 : yr;
    if (fy === currentYear || fy === currentYear - 1 || fy === currentYear - 2) {
      const resultRow = results.find((r) => r.monthIndex === mo);
      if (resultRow) {
        resultRow[fy] = (resultRow[fy] ?? 0) + amount;
      }
    }
  }

  return results;
}

/**
 * 3-Year monthly Accrual Revenue series (GL >= 2026-03-01, invoices net < 2026-03-01).
 */
export async function getThreeYearMonthlyRevenue(currentYear: number) {
  const startFY = getFinancialYearRange(currentYear - 2).start;
  const endFY = getFinancialYearRange(currentYear).end;

  const rawAccrual = await db.execute(sql`
    WITH accrual_rev AS (${analysisAccrualRevenueSubquery()})
    SELECT TO_CHAR(dt, 'YYYY-MM-DD') AS dt, amount
    FROM accrual_rev
    WHERE dt >= ${startFY}::date AND dt < ${endFY}::date
  `);

  return buildThreeYearMonthlyGrid(
    currentYear,
    rawAccrual.rows as Array<{ dt: string; amount: string }>,
  );
}

/**
 * 3-Year monthly Cash Collected series (`income` receipts) for the optional chart toggle.
 */
export async function getThreeYearMonthlyCashCollected(currentYear: number) {
  const startFY = getFinancialYearRange(currentYear - 2).start;
  const endFY = getFinancialYearRange(currentYear).end;

  const rawIncome = await db
    .select({
      dt: income.date,
      amount: income.amount,
    })
    .from(income)
    .where(and(gte(income.date, startFY), lt(income.date, endFY)));

  return buildThreeYearMonthlyGrid(currentYear, rawIncome);
}

export async function getClientConcentration(year: number) {
  const { start, end } = getFinancialYearRange(year);

  // Get total cash collected per client
  const clientIncomeRaw = await db
    .select({
      clientId: income.clientId,
      totalIncome: sql<number>`coalesce(sum(${income.amount}), 0)`.mapWith(Number),
    })
    .from(income)
    .where(and(gte(income.date, start), lt(income.date, end)))
    .groupBy(income.clientId);

  // Get total accrual revenue (invoiced net of discount/VAT) per client
  const clientInvoicedRaw = await db
    .select({
      clientId: invoices.clientId,
      totalInvoiced:
        sql<number>`coalesce(sum(${invoices.subtotal}::numeric - coalesce(${invoices.discountAmount}::numeric, 0)), 0)`.mapWith(
          Number,
        ),
    })
    .from(invoices)
    .where(
      and(
        gte(invoices.invoiceDate, start),
        lt(invoices.invoiceDate, end),
        inArray(invoices.status, ['issued', 'partially_paid', 'paid', 'overdue', 'written_off']),
      ),
    )
    .groupBy(invoices.clientId);

  // Get total expenses per client
  const clientExpensesRaw = await db
    .select({
      clientId: expenses.clientId,
      totalExpenses: sql<number>`coalesce(sum(${expenses.amount}), 0)`.mapWith(Number),
    })
    .from(expenses)
    .where(and(gte(expenses.date, start), lt(expenses.date, end)))
    .groupBy(expenses.clientId);

  const allClients = await db.select().from(clients);

  const incomeMap = new Map(clientIncomeRaw.map((r) => [r.clientId, r.totalIncome]));
  const invoicedMap = new Map(clientInvoicedRaw.map((r) => [r.clientId, r.totalInvoiced]));
  const expenseMap = new Map(clientExpensesRaw.map((r) => [r.clientId, r.totalExpenses]));

  let overallTotalRevenue = 0;
  for (const client of allClients) {
    const invAmt = invoicedMap.get(client.id) || 0;
    overallTotalRevenue += invAmt;
  }

  const results = allClients.map((client) => {
    const totalCash = incomeMap.get(client.id) || 0;
    const totalInv = invoicedMap.get(client.id) || 0;
    const totalExp = expenseMap.get(client.id) || 0;
    const netProfit = totalInv - totalExp;
    const percentage = overallTotalRevenue > 0 ? (totalInv / overallTotalRevenue) * 100 : 0;

    return {
      id: client.id,
      name: client.name,
      totalIncome: totalCash,
      totalInvoiced: totalInv,
      totalExpenses: totalExp,
      netProfit,
      percentage,
    };
  });

  // Filter out clients with no income/invoiced/expenses and sort by invoiced desc, then cash desc
  return results
    .filter((r) => r.totalIncome > 0 || r.totalInvoiced > 0 || r.totalExpenses > 0)
    .sort((a, b) => b.totalInvoiced - a.totalInvoiced || b.totalIncome - a.totalIncome);
}

export async function getMonthlyFinancialsBreakdownForYear(year: number) {
  const MONTH_NAMES = [
    'Mar',
    'Apr',
    'May',
    'Jun',
    'Jul',
    'Aug',
    'Sep',
    'Oct',
    'Nov',
    'Dec',
    'Jan',
    'Feb',
  ];
  const months: { period: string; monthLabel: string }[] = [];

  // Financial year months: March year to February year+1
  for (let i = 0; i < 12; i += 1) {
    const mName = MONTH_NAMES[i];
    const calYear = i < 10 ? year : year + 1;
    const calMonth = i < 10 ? i + 3 : i - 9;
    const period = `${calYear}-${String(calMonth).padStart(2, '0')}`;
    const monthLabel = `${mName} ${calYear}`;
    months.push({ period, monthLabel });
  }

  // Get monthly cash collected
  const incomeRows = await db.execute(sql`
    SELECT TO_CHAR(date::date, 'YYYY-MM') AS month, COALESCE(SUM(amount), 0) AS total
    FROM income
    WHERE EXTRACT(YEAR FROM (date::date - INTERVAL '2 months'))::int = ${Number(year)}
    GROUP BY TO_CHAR(date::date, 'YYYY-MM')
  `);

  // Get monthly accrual revenue (hybrid GL >= cutover + invoices < cutover)
  const accrualRevRows = await db.execute(sql`
    WITH accrual_rev AS (${analysisAccrualRevenueSubquery()})
    SELECT TO_CHAR(dt, 'YYYY-MM') AS month, COALESCE(SUM(amount), 0) AS total
    FROM accrual_rev
    WHERE EXTRACT(YEAR FROM (dt - INTERVAL '2 months'))::int = ${Number(year)}
    GROUP BY TO_CHAR(dt, 'YYYY-MM')
  `);

  // Get monthly operating expenses (hybrid GL >= cutover + expenses < cutover)
  const expenseRows = await db.execute(sql`
    WITH opex AS (${analysisOperatingExpensesSubquery()})
    SELECT TO_CHAR(dt, 'YYYY-MM') AS month, COALESCE(SUM(amount), 0) AS total
    FROM opex
    WHERE EXTRACT(YEAR FROM (dt - INTERVAL '2 months'))::int = ${Number(year)}
    GROUP BY TO_CHAR(dt, 'YYYY-MM')
  `);

  const incomeMap = new Map((incomeRows.rows as any[]).map((r) => [r.month, Number(r.total)]));
  const accrualMap = new Map((accrualRevRows.rows as any[]).map((r) => [r.month, Number(r.total)]));
  const expenseMap = new Map((expenseRows.rows as any[]).map((r) => [r.month, Number(r.total)]));

  let prevRevenue = 0;
  return months.map(({ period, monthLabel }, idx) => {
    const received = incomeMap.get(period) || 0;
    const invoiced = accrualMap.get(period) || 0;
    const expensesAmt = expenseMap.get(period) || 0;
    const netProfit = invoiced - expensesAmt;

    let momGrowth: number | null = null;
    if (idx > 0) {
      if (prevRevenue > 0) {
        momGrowth = ((invoiced - prevRevenue) / prevRevenue) * 100;
      } else if (invoiced > 0) {
        momGrowth = 100;
      } else {
        momGrowth = 0;
      }
    }
    prevRevenue = invoiced;

    return {
      period,
      monthLabel,
      invoiced,
      received,
      expenses: expensesAmt,
      netProfit,
      momGrowth,
    };
  });
}
