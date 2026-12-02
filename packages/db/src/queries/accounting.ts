import { db } from '../client';
import {
  chartAccounts,
  journalEntries,
  journalLines,
  accountingPeriods,
} from '../schema/accounting';
import { user } from '../schema/auth';
import { snapshots } from '../schema/snapshots';
import { divisions } from '../schema/divisions';
import { clients } from '../schema/clients';
import { invoices } from '../schema/billing';
import { creditApplications } from '../schema/credits';
import { income } from '../schema/income';
import { getOrganisationSettings } from './billing';
import { eq, ne, and, desc, asc, sql, inArray } from 'drizzle-orm';

// ── Chart of Accounts ─────────────────────────────────────────────────────────

export const CORE_CHART_ACCOUNTS = [
  {
    code: '1010',
    name: 'Business Cheque Account',
    type: 'asset' as const,
    description: 'Primary operational bank account',
  },
  {
    code: '1020',
    name: 'Savings Account',
    type: 'asset' as const,
    description: 'PMG Share cash holding account',
  },
  {
    code: '1030',
    name: 'Tax Reserve Account',
    type: 'asset' as const,
    description: 'Dedicated cash pocket for SARS CIT and DWT provisions',
  },
  {
    code: '1100',
    name: 'Accounts Receivable',
    type: 'asset' as const,
    description: 'Unpaid customer invoices',
  },
  {
    code: '1250',
    name: "Director's Loan Account",
    type: 'asset' as const,
    description: 'Loan to/from director (clear by 28 Feb per SARS s64E(4))',
  },
  {
    code: '1500',
    name: 'Property, Plant & Equipment',
    type: 'asset' as const,
    description: 'Capitalized fixed assets costing R7,000 or more',
  },
  {
    code: '1510',
    name: 'Accumulated Depreciation',
    type: 'asset' as const,
    description: 'Contra-asset reducing carrying value of PPE',
  },
  {
    code: '2140',
    name: 'Client Overpayment Credits',
    type: 'liability' as const,
    description: 'Unallocated customer credits and overpayments',
  },
  {
    code: '2150',
    name: 'VAT Output Control',
    type: 'liability' as const,
    description: 'VAT collected on sales invoices (when VAT registered)',
  },
  {
    code: '2160',
    name: 'SARS Income Tax & DWT Payable',
    type: 'liability' as const,
    description: 'Provisioned corporate income tax and 20% Dividends Tax owed to SARS',
  },
  {
    code: '3010',
    name: "Owner's Capital",
    type: 'equity' as const,
    description: 'Issued share capital and owner capital injections',
  },
  {
    code: '3040',
    name: 'Dividends Declared',
    type: 'equity' as const,
    description: 'Contra-equity for formal shareholder dividends (Companies Act s46)',
  },
  {
    code: '3150',
    name: 'PMG Share Equity Reserve',
    type: 'equity' as const,
    description: 'Accumulated PMG Share retained reserve from billing income',
  },
  {
    code: '4010',
    name: 'Sales Revenue',
    type: 'revenue' as const,
    description: 'Gross income from client billing',
  },
  {
    code: '4030',
    name: 'Interest Income',
    type: 'revenue' as const,
    description: 'Bank and savings account interest earned',
  },
  {
    code: '5010',
    name: 'Hosting & Infrastructure',
    type: 'expense' as const,
    description: 'Servers, VPS, domains, cloud hosting',
  },
  {
    code: '5020',
    name: 'Software & SaaS Subscriptions',
    type: 'expense' as const,
    description: 'Claude, Antigravity, software tools',
  },
  {
    code: '5030',
    name: 'Office & Small Equipment',
    type: 'expense' as const,
    description: 'Office supplies, stationery, printing & SARS <R7,000 small-asset write-offs',
  },
  {
    code: '5090',
    name: 'Contractor & Freelance Fees',
    type: 'expense' as const,
    description: 'Direct project subcontractor costs',
  },
  {
    code: '5110',
    name: 'Bank Charges',
    type: 'expense' as const,
    description: 'Monthly bank account fees, EFT fees, and card charges',
  },
  {
    code: '5120',
    name: 'Staff Costs & Director Remuneration',
    type: 'expense' as const,
    description: 'Monthly director salary and 0% PAYE performance bonuses',
  },
  {
    code: '5130',
    name: 'Growth & Development / Reinvestment',
    type: 'expense' as const,
    description: 'Business expansion and development',
  },
  {
    code: '5140',
    name: 'Miscellaneous Expense',
    type: 'expense' as const,
    description: 'General operational expenses',
  },
  {
    code: '5150',
    name: 'Bad Debt Expense',
    type: 'expense' as const,
    description: 'Uncollectible invoice write-offs',
  },
  {
    code: '5160',
    name: 'Income Tax Expense',
    type: 'expense' as const,
    description: 'Monthly and annual SARS corporate income tax provision',
  },
  {
    code: '5170',
    name: 'Depreciation Expense',
    type: 'expense' as const,
    description: 'Annual wear-and-tear depreciation on capitalized PPE',
  },
];

export async function ensureCoreChartAccounts() {
  try {
    for (const acc of CORE_CHART_ACCOUNTS) {
      await db
        .insert(chartAccounts)
        .values({
          code: acc.code,
          name: acc.name,
          type: acc.type,
          description: acc.description,
          isActive: true,
          isPostingAccount: true,
        })
        .onConflictDoUpdate({
          target: chartAccounts.code,
          set: {
            isActive: true,
            isPostingAccount: true,
          },
        });
    }

    // Ensure all existing chart of accounts are active and selectable
    await db.update(chartAccounts).set({ isActive: true }).where(eq(chartAccounts.isActive, false));

    // Repair any historical PMG Share journal lines that erroneously credited
    // Equity Reserve (3150) instead of Business Cheque Account (1010), which
    // overstated combined liquid cash (1010 + 1020) and equity.
    const [pmgAccount] = await db
      .select({ id: chartAccounts.id })
      .from(chartAccounts)
      .where(eq(chartAccounts.code, '3150'))
      .limit(1);

    if (pmgAccount) {
      const [bankAccount] = await db
        .select({ id: chartAccounts.id })
        .from(chartAccounts)
        .where(eq(chartAccounts.code, '1010'))
        .limit(1);

      if (bankAccount) {
        const pmgEntries = await db
          .select({ id: journalEntries.id })
          .from(journalEntries)
          .where(sql`${journalEntries.description} LIKE 'PMG Share%'`);

        if (pmgEntries.length > 0) {
          const entryIds = pmgEntries.map((e) => e.id);
          await db
            .update(journalLines)
            .set({ accountId: bankAccount.id })
            .where(
              and(
                inArray(journalLines.journalEntryId, entryIds),
                eq(journalLines.accountId, pmgAccount.id),
                sql`${journalLines.credit} IS NOT NULL`,
              ),
            );
        }
      }
    }
  } catch (err) {
    console.error('ensureCoreChartAccounts error:', err);
  }
}

export async function ensurePmgShareReserveAccount() {
  return ensureCoreChartAccounts();
}

/**
 * Returns all chart accounts ordered by code.
 */
export async function getAllChartAccounts() {
  return db.select().from(chartAccounts).orderBy(asc(chartAccounts.code));
}

/**
 * Returns only active chart accounts ordered by code.
 */
export async function getActiveChartAccounts() {
  return db
    .select()
    .from(chartAccounts)
    .where(eq(chartAccounts.isActive, true))
    .orderBy(asc(chartAccounts.code));
}

/**
 * Returns ALL chart accounts grouped by type for the UI.
 * Includes both active and inactive accounts so deactivating doesn't hide them.
 */
export async function getChartAccountsByType() {
  const accounts = await getAllChartAccounts();
  const grouped: Record<string, typeof accounts> = {
    asset: [],
    liability: [],
    equity: [],
    revenue: [],
    expense: [],
  };
  for (const account of accounts) {
    grouped[account.type]?.push(account);
  }
  return grouped;
}

/**
 * Fetches a single chart account by id.
 */
export async function getChartAccountById(id: string) {
  const [account] = await db.select().from(chartAccounts).where(eq(chartAccounts.id, id)).limit(1);
  return account ?? null;
}

/**
 * Returns the next available account code for a given type.
 * Uses the type prefix + next sequential number (e.g. 1001, 1002 for assets).
 */
export async function getNextAccountCode(
  type: 'asset' | 'liability' | 'equity' | 'revenue' | 'expense',
): Promise<string> {
  const prefix = { asset: 1, liability: 2, equity: 3, revenue: 4, expense: 5 }[type];

  const [last] = await db
    .select({ code: chartAccounts.code })
    .from(chartAccounts)
    .where(sql`${chartAccounts.code} LIKE ${`${prefix}%`}`)
    .orderBy(desc(chartAccounts.code))
    .limit(1);

  if (!last) return `${prefix}001`;
  const num = parseInt(last.code.slice(1), 10) + 1;
  return `${prefix}${String(num).padStart(3, '0')}`;
}

// ── Journal Entries ───────────────────────────────────────────────────────────

/**
 * Returns journal entries with pagination, ordered by date descending.
 */
export async function getJournalEntries({
  page = 1,
  pageSize = 20,
  status,
  period,
  year,
  divisionId,
}: {
  page?: number;
  pageSize?: number;
  status?: string;
  period?: string;
  year?: number;
  divisionId?: string;
} = {}) {
  const conditions = [];
  if (status) conditions.push(eq(journalEntries.status, status as any));
  if (period) conditions.push(eq(journalEntries.period, period));
  if (divisionId) conditions.push(eq(journalEntries.divisionId, divisionId));
  if (year) {
    conditions.push(sql`${journalEntries.period} >= ${`${year}-03`}`);
    conditions.push(sql`${journalEntries.period} <= ${`${year + 1}-02`}`);
  }

  const where = conditions.length > 0 ? and(...conditions) : undefined;

  const [countResult] = await db
    .select({ count: sql<number>`count(*)::int` })
    .from(journalEntries)
    .where(where);

  const data = await db
    .select()
    .from(journalEntries)
    .where(where)
    .orderBy(desc(journalEntries.entryDate), desc(journalEntries.createdAt))
    .offset((page - 1) * pageSize)
    .limit(pageSize);

  return {
    data,
    total: countResult?.count ?? 0,
    page,
    pageSize,
  };
}

export type MonthlyJournalSummary = {
  month: string;
  count: number;
  postedCount: number;
  draftCount: number;
  totalPostedValue: number;
};

/**
 * Returns a monthly summary of journal entries for a given financial year.
 */
export async function getJournalMonthlySummaries(
  year: number,
  status?: string,
): Promise<MonthlyJournalSummary[]> {
  const conditions = [
    sql`${journalEntries.period} >= ${`${year}-03`}`,
    sql`${journalEntries.period} <= ${`${year + 1}-02`}`,
  ];

  if (status) conditions.push(eq(journalEntries.status, status as any));

  const result = await db
    .select({
      month: journalEntries.period,
      count: sql<number>`count(DISTINCT ${journalEntries.id})::int`,
      postedCount: sql<number>`count(DISTINCT CASE WHEN ${journalEntries.status} = 'posted' THEN ${journalEntries.id} ELSE NULL END)::int`,
      draftCount: sql<number>`count(DISTINCT CASE WHEN ${journalEntries.status} = 'draft' THEN ${journalEntries.id} ELSE NULL END)::int`,
      totalPostedValue: sql<number>`COALESCE(SUM(CASE WHEN ${journalEntries.status} = 'posted' THEN ${journalLines.debit} ELSE 0 END), 0)::numeric`,
    })
    .from(journalEntries)
    .leftJoin(journalLines, eq(journalEntries.id, journalLines.journalEntryId))
    .where(and(...conditions))
    .groupBy(journalEntries.period)
    .orderBy(desc(journalEntries.period));

  return result.map((r) => ({
    month: r.month,
    count: r.count,
    postedCount: r.postedCount,
    draftCount: r.draftCount,
    totalPostedValue: Number(r.totalPostedValue),
  }));
}

/**
 * Fetches a journal entry with its lines.
 */
export async function getJournalEntryWithLines(id: string) {
  const [entry] = await db.select().from(journalEntries).where(eq(journalEntries.id, id)).limit(1);

  if (!entry) return null;

  const lines = await db
    .select()
    .from(journalLines)
    .where(eq(journalLines.journalEntryId, id))
    .orderBy(asc(journalLines.createdAt));

  return { ...entry, lines };
}

export type JournalEntryLineRow = {
  id: string;
  journalEntryId: string;
  accountId: string;
  accountCode: string;
  accountName: string;
  debit: number;
  credit: number;
  description: string | null;
};

/**
 * Returns all journal lines (with account code/name joined) for a batch of
 * journal entry ids in a single query — used by report generation that
 * needs every entry's lines without the N+1 cost of calling
 * getJournalEntryWithLines per entry.
 */
export async function getJournalLinesForEntries(
  entryIds: string[],
): Promise<JournalEntryLineRow[]> {
  if (entryIds.length === 0) return [];

  const rows = await db
    .select({
      id: journalLines.id,
      journalEntryId: journalLines.journalEntryId,
      accountId: journalLines.accountId,
      accountCode: chartAccounts.code,
      accountName: chartAccounts.name,
      debit: journalLines.debit,
      credit: journalLines.credit,
      description: journalLines.description,
    })
    .from(journalLines)
    .innerJoin(chartAccounts, eq(journalLines.accountId, chartAccounts.id))
    .where(inArray(journalLines.journalEntryId, entryIds))
    .orderBy(asc(journalLines.createdAt));

  return rows.map((r) => ({
    ...r,
    debit: Number(r.debit ?? 0),
    credit: Number(r.credit ?? 0),
  }));
}

/**
 * Validates that a set of journal lines balance (total debits = total credits).
 */
export function validateJournalLines(
  lines: { debit?: string | number | null; credit?: string | number | null }[],
): { valid: boolean; totalDebits: number; totalCredits: number; error?: string } {
  let totalDebits = 0;
  let totalCredits = 0;

  for (const line of lines) {
    const debit = line.debit ? Number(line.debit) : 0;
    const credit = line.credit ? Number(line.credit) : 0;

    if (debit > 0 && credit > 0) {
      return {
        valid: false,
        totalDebits,
        totalCredits,
        error: 'A line cannot have both a debit and credit amount.',
      };
    }
    if (debit <= 0 && credit <= 0) {
      return {
        valid: false,
        totalDebits,
        totalCredits,
        error: 'Each line must have either a debit or credit amount greater than zero.',
      };
    }

    totalDebits += debit;
    totalCredits += credit;
  }

  if (lines.length < 2) {
    return {
      valid: false,
      totalDebits,
      totalCredits,
      error: 'A journal entry must have at least two lines.',
    };
  }

  const totalDebitsCents = Math.round(totalDebits * 100);
  const totalCreditsCents = Math.round(totalCredits * 100);
  if (totalDebitsCents !== totalCreditsCents) {
    return {
      valid: false,
      totalDebits,
      totalCredits,
      error: `Journal entry does not balance. Debits (R${(totalDebitsCents / 100).toFixed(2)}) ≠ Credits (R${(totalCreditsCents / 100).toFixed(2)}).`,
    };
  }

  return { valid: true, totalDebits, totalCredits };
}

/**
 * Returns the next journal entry number (JE-YYYY-NNNN) using an atomic DB allocator.
 * Can receive an optional tx transaction context and the entry date.
 * The year is derived from the entryDate parameter, not the server clock.
 */
export async function getNextJournalEntryNumber(
  txOrDate?: any,
  entryDate?: string,
): Promise<string> {
  // Handle overloaded parameters: (tx, entryDate) or (entryDate) or ()
  let tx: any;
  let dateStr: string;

  if (typeof txOrDate === 'string') {
    // Called as getNextJournalEntryNumber(entryDate)
    tx = undefined;
    dateStr = txOrDate;
  } else if (txOrDate && entryDate) {
    // Called as getNextJournalEntryNumber(tx, entryDate)
    tx = txOrDate;
    dateStr = entryDate;
  } else if (txOrDate) {
    // Called as getNextJournalEntryNumber(tx) - backward compat, use current year
    tx = txOrDate;
    dateStr = new Date().toISOString().slice(0, 10);
  } else {
    // Called as getNextJournalEntryNumber() - use current year
    dateStr = new Date().toISOString().slice(0, 10);
  }

  const parsedYear = Number(dateStr.slice(0, 4));
  const year =
    Number.isInteger(parsedYear) && parsedYear >= 1900 && parsedYear <= 2100
      ? parsedYear
      : new Date().getUTCFullYear();
  const prefix = `JE-${year}-`;
  const client = tx || db;

  const result = await client.execute(sql`
    INSERT INTO journal_sequences (year, last_sequence, updated_at)
    VALUES (${year}, 1, NOW())
    ON CONFLICT (year)
    DO UPDATE SET
      last_sequence = journal_sequences.last_sequence + 1,
      updated_at = NOW()
    RETURNING last_sequence
  `);

  const rows = (result as any)?.rows ?? (Array.isArray(result) ? result : []);
  const sequence = (rows[0] as { last_sequence: number } | undefined)?.last_sequence ?? 1;
  return `${prefix}${String(sequence).padStart(4, '0')}`;
}

// ── Accounting Periods ────────────────────────────────────────────────────────

/**
 * Returns all accounting periods ordered by period descending.
 * Resolves closedBy/lockedBy user IDs to user names.
 */
export async function getAllAccountingPeriods() {
  const rows = await db.select().from(accountingPeriods).orderBy(desc(accountingPeriods.period));

  // Collect unique user IDs to batch-resolve names
  const userIds = [
    ...new Set(
      [...rows.map((r) => r.closedBy), ...rows.map((r) => r.lockedBy)].filter(
        (id): id is string => !!id,
      ),
    ),
  ];

  if (userIds.length === 0) {
    return rows.map((r) => ({ ...r, closedByName: null, lockedByName: null }));
  }

  const users = await db
    .select({ id: user.id, name: user.name })
    .from(user)
    .where(inArray(user.id, userIds));

  const userMap = new Map(users.map((u) => [u.id, u.name]));

  return rows.map((r) => ({
    ...r,
    closedByName: r.closedBy ? (userMap.get(r.closedBy) ?? r.closedBy) : null,
    lockedByName: r.lockedBy ? (userMap.get(r.lockedBy) ?? r.lockedBy) : null,
  }));
}

export type AccountingPeriodWithNames = Awaited<ReturnType<typeof getAllAccountingPeriods>>[number];

/**
 * Returns the current open period (YYYY-MM) or null.
 */
export async function getCurrentOpenPeriod() {
  const [period] = await db
    .select()
    .from(accountingPeriods)
    .where(eq(accountingPeriods.status, 'open'))
    .orderBy(desc(accountingPeriods.period))
    .limit(1);
  return period ?? null;
}

/**
 * Checks if a given period (YYYY-MM) is open for journal entries.
 */
export async function isPeriodOpen(period: string): Promise<boolean> {
  // Check if a snapshot exists for this period. If so, it is closed/locked.
  const [snapshot] = await db
    .select({ id: snapshots.id })
    .from(snapshots)
    .where(eq(snapshots.period, period))
    .limit(1);

  if (snapshot) {
    return false;
  }

  const [row] = await db
    .select({ status: accountingPeriods.status })
    .from(accountingPeriods)
    .where(eq(accountingPeriods.period, period))
    .limit(1);

  // If period doesn't exist in the table, treat it as open
  return !row || row.status === 'open';
}

// ── Trial Balance ─────────────────────────────────────────────────────────────

export type TrialBalanceRow = {
  accountId: string;
  accountCode: string;
  accountName: string;
  accountType: string;
  debit: number;
  credit: number;
  totalDebits: number;
  totalCredits: number;
  balance: number;
};

/**
 * Resolves a period key (e.g. "2027-FY", "2026-03", "2026-H1", "2026-Q1")
 * to explicit startDate and endDate for South African Financial Years (1 Mar - 28/29 Feb).
 */
export function resolvePeriodDateRange(period?: string): { startDate?: string; endDate?: string } {
  if (!period || period === 'all') return {};

  // Annual Financial Year, e.g. "2027-FY" or "2026-FY"
  if (period.endsWith('-FY')) {
    const fyYear = parseInt(period.split('-')[0] ?? '', 10);
    const startYear = fyYear - 1;
    const isLeap = (fyYear % 4 === 0 && fyYear % 100 !== 0) || fyYear % 400 === 0;
    const febDays = isLeap ? 29 : 28;
    return {
      startDate: `${startYear}-03-01`,
      endDate: `${fyYear}-02-${febDays}`,
    };
  }

  // Monthly, e.g. "2026-03"
  if (/^\d{4}-\d{2}$/.test(period)) {
    const [y = 0, m = 1] = period.split('-').map(Number);
    const lastDay = new Date(y, m, 0).getDate();
    return {
      startDate: `${period}-01`,
      endDate: `${period}-${String(lastDay).padStart(2, '0')}`,
    };
  }

  return {};
}

/**
 * Returns the list of available fiscal years based on actual transaction dates
 * recorded in the database, ordered from newest to oldest.
 */
export async function getAvailableFiscalYears(): Promise<string[]> {
  const result = await db.execute(sql<{ earliest_date: string | null }>`
    SELECT MIN(min_date) as earliest_date FROM (
      SELECT MIN(entry_date) as min_date FROM journal_entries WHERE status = 'posted'
      UNION ALL
      SELECT MIN(invoice_date) as min_date FROM invoices
    ) sub
  `);

  const row = result.rows[0] as { earliest_date?: string | null } | undefined;
  const earliestDateStr = row?.earliest_date;
  const now = new Date();
  const sastMonth = now.getUTCMonth();
  const sastYear = now.getUTCFullYear();
  const currentFyYear = sastMonth < 2 ? sastYear : sastYear + 1;

  if (!earliestDateStr || typeof earliestDateStr !== 'string') {
    return [`${currentFyYear}-FY`];
  }

  const earliest = new Date(earliestDateStr);
  const earliestMonth = earliest.getUTCMonth();
  const earliestYear = earliest.getUTCFullYear();
  const earliestFyYear = earliestMonth < 2 ? earliestYear : earliestYear + 1;

  const years: string[] = [];
  for (let y = currentFyYear; y >= earliestFyYear; y--) {
    years.push(`${y}-FY`);
  }
  return years;
}

/**
 * Returns trial balance data: for each posting account, the sum of debits and
 * credits across only posted journal lines, optionally filtered by period.
 * Uses a subquery to ensure only journal lines belonging to posted entries
 * are aggregated — void/draft entries are excluded.
 */
export async function getTrialBalance(
  period?: string,
  divisionId?: string,
  startDate?: string,
  endDate?: string,
): Promise<TrialBalanceRow[]> {
  const range = resolvePeriodDateRange(period);
  const effectiveStart = startDate || range.startDate;
  const effectiveEnd = endDate || range.endDate;

  const entryConditions = [eq(journalEntries.status, 'posted')];
  if (period && !period.endsWith('-FY') && !/^\d{4}-\d{2}$/.test(period)) {
    entryConditions.push(eq(journalEntries.period, period));
  }
  if (divisionId) entryConditions.push(eq(journalEntries.divisionId, divisionId));
  if (effectiveStart) entryConditions.push(sql`${journalEntries.entryDate} >= ${effectiveStart}`);
  if (effectiveEnd) entryConditions.push(sql`${journalEntries.entryDate} <= ${effectiveEnd}`);

  const accountConditions = [
    eq(chartAccounts.isPostingAccount, true),
    eq(chartAccounts.isActive, true),
  ];

  // Subquery: aggregate debits/credits only from posted journal entries
  // Note: raw SQL fields in subqueries MUST have an explicit .as('alias')
  // for Drizzle ORM to be able to reference them from the outer query.
  const postedLineTotals = db
    .select({
      accountId: journalLines.accountId,
      totalDebits: sql<string>`COALESCE(SUM(${journalLines.debit}::numeric), 0)`.as('totalDebits'),
      totalCredits: sql<string>`COALESCE(SUM(${journalLines.credit}::numeric), 0)`.as(
        'totalCredits',
      ),
    })
    .from(journalLines)
    .innerJoin(
      journalEntries,
      and(eq(journalLines.journalEntryId, journalEntries.id), ...entryConditions),
    )
    .groupBy(journalLines.accountId)
    .as('posted_line_totals');

  const rows = await db
    .select({
      accountId: chartAccounts.id,
      accountCode: chartAccounts.code,
      accountName: chartAccounts.name,
      accountType: chartAccounts.type,
      totalDebits: sql<string>`COALESCE(${postedLineTotals.totalDebits}, 0)`,
      totalCredits: sql<string>`COALESCE(${postedLineTotals.totalCredits}, 0)`,
    })
    .from(chartAccounts)
    .leftJoin(postedLineTotals, eq(postedLineTotals.accountId, chartAccounts.id))
    .where(and(...accountConditions))
    .orderBy(asc(chartAccounts.code));

  return rows
    .map((r) => {
      const debits = Number(r.totalDebits);
      const credits = Number(r.totalCredits);
      return {
        ...r,
        debit: debits,
        credit: credits,
        totalDebits: debits,
        totalCredits: credits,
        balance: debits - credits,
      };
    })
    .filter((r) => Math.abs(r.totalDebits) >= 0.01 || Math.abs(r.totalCredits) >= 0.01);
}

// ── Balance Sheet ─────────────────────────────────────────────────────────────

export type BalanceSheetAccountRow = {
  accountId: string;
  accountCode: string;
  accountName: string;
  accountType: string;
  amount: number;
};

export type BalanceSheetResult = {
  assets: BalanceSheetAccountRow[];
  totalAssets: number;
  liabilities: BalanceSheetAccountRow[];
  totalLiabilities: number;
  equity: BalanceSheetAccountRow[];
  totalEquity: number;
  netIncome: number;
  totalLiabilitiesAndEquity: number;
};

export async function getBalanceSheet(
  period?: string,
  divisionId?: string,
  _startDate?: string,
  endDate?: string,
): Promise<BalanceSheetResult> {
  // Balance Sheet is a point-in-time (cumulative) statement as of effectiveEnd.
  // Never filter by a lower-bound startDate, which would drop prior-period balances.
  const range = resolvePeriodDateRange(period);
  const effectiveEnd = endDate || range.endDate;

  // Balance Sheet is cumulative inception-to-date through `effectiveEnd`
  const entryConditions = [eq(journalEntries.status, 'posted')];
  if (divisionId) entryConditions.push(eq(journalEntries.divisionId, divisionId));
  if (effectiveEnd) entryConditions.push(sql`${journalEntries.entryDate} <= ${effectiveEnd}`);

  const postedLineTotals = db
    .select({
      accountId: journalLines.accountId,
      totalDebits: sql<string>`COALESCE(SUM(${journalLines.debit}::numeric), 0)`.as('totalDebits'),
      totalCredits: sql<string>`COALESCE(SUM(${journalLines.credit}::numeric), 0)`.as(
        'totalCredits',
      ),
    })
    .from(journalLines)
    .innerJoin(
      journalEntries,
      and(eq(journalLines.journalEntryId, journalEntries.id), ...entryConditions),
    )
    .groupBy(journalLines.accountId)
    .as('posted_line_totals');

  const rows = await db
    .select({
      accountId: chartAccounts.id,
      accountCode: chartAccounts.code,
      accountName: chartAccounts.name,
      accountType: chartAccounts.type,
      totalDebits: sql<string>`COALESCE(${postedLineTotals.totalDebits}, 0)`,
      totalCredits: sql<string>`COALESCE(${postedLineTotals.totalCredits}, 0)`,
    })
    .from(chartAccounts)
    .leftJoin(postedLineTotals, eq(postedLineTotals.accountId, chartAccounts.id))
    .where(and(eq(chartAccounts.isPostingAccount, true), eq(chartAccounts.isActive, true)))
    .orderBy(asc(chartAccounts.code));

  const assets: BalanceSheetAccountRow[] = [];
  const liabilities: BalanceSheetAccountRow[] = [];
  const equity: BalanceSheetAccountRow[] = [];

  let totalRev = 0;
  let totalExp = 0;

  for (const r of rows) {
    const debits = Number(r.totalDebits);
    const credits = Number(r.totalCredits);

    if (r.accountType === 'asset') {
      const amount = debits - credits;
      if (Math.abs(amount) > 0.01) assets.push({ ...r, amount });
    } else if (r.accountType === 'liability') {
      const amount = credits - debits;
      if (Math.abs(amount) > 0.01) liabilities.push({ ...r, amount });
    } else if (r.accountType === 'equity') {
      const amount = credits - debits;
      if (Math.abs(amount) > 0.01) equity.push({ ...r, amount });
    } else if (r.accountType === 'revenue') {
      totalRev += credits - debits;
    } else if (r.accountType === 'expense') {
      totalExp += debits - credits;
    }
  }

  const netIncome = totalRev - totalExp;
  const totalAssets = assets.reduce((sum, a) => sum + a.amount, 0);
  const totalLiabilities = liabilities.reduce((sum, l) => sum + l.amount, 0);
  const totalEquity = equity.reduce((sum, e) => sum + e.amount, 0) + netIncome;
  const totalLiabilitiesAndEquity = totalLiabilities + totalEquity;

  return {
    assets,
    totalAssets,
    liabilities,
    totalLiabilities,
    equity,
    totalEquity,
    netIncome,
    totalLiabilitiesAndEquity,
  };
}

// ── Cash Flow Statement ───────────────────────────────────────────────────────

export type CashFlowCategoryRow = {
  description: string;
  amount: number;
};

export type CashFlowResult = {
  operatingActivities: CashFlowCategoryRow[];
  netOperatingCashFlow: number;
  investingFinancingActivities: CashFlowCategoryRow[];
  netInvestingFinancingCashFlow: number;
  netCashIncrease: number;
  startingCashBalance: number;
  endingCashBalance: number;
};

export async function getCashFlowStatement(
  period?: string,
  divisionId?: string,
  startDate?: string,
  endDate?: string,
): Promise<CashFlowResult> {
  const range = resolvePeriodDateRange(period);
  const effectiveStart = startDate || range.startDate;
  const effectiveEnd = endDate || range.endDate;
  const CASH_CODES = ['1010', '1020', '1030'];

  const sumCashBalance = async (dateOp: '<' | '<=', cutoffDate?: string): Promise<number> => {
    const conds = [eq(journalEntries.status, 'posted'), inArray(chartAccounts.code, CASH_CODES)];
    if (divisionId) conds.push(eq(journalEntries.divisionId, divisionId));
    if (cutoffDate) {
      conds.push(
        dateOp === '<'
          ? sql`${journalEntries.entryDate} < ${cutoffDate}`
          : sql`${journalEntries.entryDate} <= ${cutoffDate}`,
      );
    }
    const [row] = await db
      .select({
        net: sql<string>`COALESCE(SUM(COALESCE(${journalLines.debit}::numeric, 0) - COALESCE(${journalLines.credit}::numeric, 0)), 0)`,
      })
      .from(journalLines)
      .innerJoin(journalEntries, eq(journalLines.journalEntryId, journalEntries.id))
      .innerJoin(chartAccounts, eq(journalLines.accountId, chartAccounts.id))
      .where(and(...conds));
    return Number(row?.net ?? 0);
  };

  const startingCashBalance = effectiveStart ? await sumCashBalance('<', effectiveStart) : 0;
  const endingCashBalance = await sumCashBalance('<=', effectiveEnd);

  const periodConds = [eq(journalEntries.status, 'posted')];
  if (divisionId) periodConds.push(eq(journalEntries.divisionId, divisionId));
  if (effectiveStart) periodConds.push(sql`${journalEntries.entryDate} >= ${effectiveStart}`);
  if (effectiveEnd) periodConds.push(sql`${journalEntries.entryDate} <= ${effectiveEnd}`);

  const lines = await db
    .select({
      entryId: journalLines.journalEntryId,
      accountCode: chartAccounts.code,
      debit: sql<string>`COALESCE(${journalLines.debit}::numeric, 0)`,
      credit: sql<string>`COALESCE(${journalLines.credit}::numeric, 0)`,
    })
    .from(journalLines)
    .innerJoin(
      journalEntries,
      and(eq(journalLines.journalEntryId, journalEntries.id), ...periodConds),
    )
    .innerJoin(chartAccounts, eq(journalLines.accountId, chartAccounts.id));

  const byEntry = new Map<string, Array<{ code: string; netCash: number }>>();
  for (const l of lines) {
    const list = byEntry.get(l.entryId) ?? [];
    list.push({ code: l.accountCode, netCash: Number(l.debit) - Number(l.credit) });
    byEntry.set(l.entryId, list);
  }

  let cashReceipts = 0;
  let cashOperatingPayments = 0;
  let cashInvesting = 0;
  let cashFinancing = 0;

  for (const entryLines of byEntry.values()) {
    const cashLines = entryLines.filter((l) => CASH_CODES.includes(l.code));
    if (cashLines.length === 0) continue;
    const cashDelta = cashLines.reduce((s, l) => s + l.netCash, 0);
    if (Math.abs(cashDelta) < 0.005) continue; // Internal bank-to-bank transfer

    const contraCodes = entryLines.filter((l) => !CASH_CODES.includes(l.code)).map((l) => l.code);
    if (contraCodes.some((c) => c === '1500')) {
      cashInvesting += cashDelta;
    } else if (contraCodes.some((c) => c === '3010' || c === '3040' || c === '1250')) {
      cashFinancing += cashDelta;
    } else if (cashDelta > 0) {
      cashReceipts += cashDelta;
    } else {
      cashOperatingPayments += cashDelta;
    }
  }

  const operatingActivities: CashFlowCategoryRow[] = [
    {
      description: 'Cash Receipts from Customers & Interest',
      amount: Number(cashReceipts.toFixed(2)),
    },
    {
      description: 'Cash Payments for Operating Expenses & Refunds',
      amount: Number(cashOperatingPayments.toFixed(2)),
    },
  ];
  const netOperatingCashFlow = Number((cashReceipts + cashOperatingPayments).toFixed(2));

  // Include investing (Fixed Assets 15xx) and financing (Long-term liabilities / Share Capital 3010 / Drawings 3030)
  const investingFinancingActivities: CashFlowCategoryRow[] = [];
  if (Math.abs(cashInvesting) >= 0.01) {
    investingFinancingActivities.push({
      description: 'Property, Plant & Equipment (Investing)',
      amount: Number(cashInvesting.toFixed(2)),
    });
  }
  if (Math.abs(cashFinancing) >= 0.01) {
    investingFinancingActivities.push({
      description: "Owner's Capital, Dividends & Director's Loan (Financing)",
      amount: Number(cashFinancing.toFixed(2)),
    });
  }
  const netInvestingFinancingCashFlow = Number((cashInvesting + cashFinancing).toFixed(2));
  const netCashIncrease = Number((endingCashBalance - startingCashBalance).toFixed(2));

  return {
    operatingActivities,
    netOperatingCashFlow,
    investingFinancingActivities,
    netInvestingFinancingCashFlow,
    netCashIncrease,
    startingCashBalance: Number(startingCashBalance.toFixed(2)),
    endingCashBalance: Number(endingCashBalance.toFixed(2)),
  };
}

// ── Profit & Loss ─────────────────────────────────────────────────────────────

export type AccountDivisionBreakdown = {
  divisionId: string;
  divisionName: string;
  amount: number;
  percentage: number;
};

export type ProfitAndLossRow = {
  accountId: string;
  accountCode: string;
  accountName: string;
  accountType: string;
  amount: number;
  divisions?: AccountDivisionBreakdown[];
};

export type ProfitAndLossResult = {
  revenue: ProfitAndLossRow[];
  totalRevenue: number;
  expenses: ProfitAndLossRow[];
  totalExpenses: number;
  /** Operating expenses excluding 5120 Director Remuneration and 5160 Income Tax */
  operatingExpenses: ProfitAndLossRow[];
  totalOperatingExpenses: number;
  /** Operating Profit (EBIT / Before Director Pay & Tax) = totalRevenue - totalOperatingExpenses */
  operatingProfit: number;
  /** 5120 Staff Costs & Director Remuneration */
  directorRemuneration: number;
  /** Net Profit Before Tax = operatingProfit - directorRemuneration */
  netProfitBeforeTax: number;
  /** 5160 Income Tax Expense */
  incomeTaxExpense: number;
  netProfit: number;
};

/**
 * Returns Profit & Loss data for a given period.
 * Revenue accounts: credits - debits (positive = income)
 * Expense accounts: debits - credits (positive = expense)
 * Uses a subquery to ensure only journal lines belonging to posted entries
 * are aggregated — void/draft entries are excluded.
 */
export async function getProfitAndLoss(
  period?: string,
  divisionId?: string,
  startDate?: string,
  endDate?: string,
): Promise<ProfitAndLossResult> {
  const range = resolvePeriodDateRange(period);
  const effectiveStart = startDate || range.startDate;
  const effectiveEnd = endDate || range.endDate;

  const entryConditions = [eq(journalEntries.status, 'posted')];
  if (period && !period.endsWith('-FY') && !/^\d{4}-\d{2}$/.test(period)) {
    entryConditions.push(eq(journalEntries.period, period));
  }
  if (divisionId) entryConditions.push(eq(journalEntries.divisionId, divisionId));
  if (effectiveStart) entryConditions.push(sql`${journalEntries.entryDate} >= ${effectiveStart}`);
  if (effectiveEnd) entryConditions.push(sql`${journalEntries.entryDate} <= ${effectiveEnd}`);

  const accountConditions = [
    eq(chartAccounts.isPostingAccount, true),
    eq(chartAccounts.isActive, true),
  ];

  // Subquery: aggregate debits/credits only from posted journal entries
  // Note: raw SQL fields in subqueries MUST have an explicit .as('alias')
  // for Drizzle ORM to be able to reference them from the outer query.
  const postedLineTotals = db
    .select({
      accountId: journalLines.accountId,
      totalDebits: sql<string>`COALESCE(SUM(${journalLines.debit}::numeric), 0)`.as('totalDebits'),
      totalCredits: sql<string>`COALESCE(SUM(${journalLines.credit}::numeric), 0)`.as(
        'totalCredits',
      ),
    })
    .from(journalLines)
    .innerJoin(
      journalEntries,
      and(eq(journalLines.journalEntryId, journalEntries.id), ...entryConditions),
    )
    .groupBy(journalLines.accountId)
    .as('posted_line_totals');

  const rows = await db
    .select({
      accountId: chartAccounts.id,
      accountCode: chartAccounts.code,
      accountName: chartAccounts.name,
      accountType: chartAccounts.type,
      totalDebits: sql<string>`COALESCE(${postedLineTotals.totalDebits}, 0)`,
      totalCredits: sql<string>`COALESCE(${postedLineTotals.totalCredits}, 0)`,
    })
    .from(chartAccounts)
    .leftJoin(postedLineTotals, eq(postedLineTotals.accountId, chartAccounts.id))
    .where(and(...accountConditions))
    .orderBy(asc(chartAccounts.code));

  const divisionMovementMap = new Map<
    string,
    { divisionId: string; divisionName: string; debits: number; credits: number }[]
  >();

  try {
    const divRows = await db
      .select({
        accountId: journalLines.accountId,
        divisionId: journalEntries.divisionId,
        divisionName: divisions.name,
        totalDebits: sql<string>`COALESCE(SUM(${journalLines.debit}::numeric), 0)`,
        totalCredits: sql<string>`COALESCE(SUM(${journalLines.credit}::numeric), 0)`,
      })
      .from(journalLines)
      .innerJoin(
        journalEntries,
        and(eq(journalLines.journalEntryId, journalEntries.id), ...entryConditions),
      )
      .innerJoin(divisions, eq(journalEntries.divisionId, divisions.id))
      .groupBy(journalLines.accountId, journalEntries.divisionId, divisions.name);

    if (Array.isArray(divRows)) {
      for (const dr of divRows) {
        if (!dr || !dr.accountId) continue;
        const list = divisionMovementMap.get(dr.accountId) || [];
        list.push({
          divisionId: dr.divisionId,
          divisionName: dr.divisionName,
          debits: Number(dr.totalDebits || 0),
          credits: Number(dr.totalCredits || 0),
        });
        divisionMovementMap.set(dr.accountId, list);
      }
    }
  } catch {
    // Graceful fallback if division query is unsupported or unmocked
  }

  const buildDivisionBreakdown = (
    divList: { divisionId: string; divisionName: string; debits: number; credits: number }[],
    totalAmount: number,
    isRevenue: boolean,
  ): AccountDivisionBreakdown[] | undefined => {
    const breakdown = divList
      .map((d) => {
        const divAmount = isRevenue ? d.credits - d.debits : d.debits - d.credits;
        const percentage = Math.abs(totalAmount) > 0.01 ? (divAmount / totalAmount) * 100 : 0;
        return {
          divisionId: d.divisionId,
          divisionName: d.divisionName,
          amount: divAmount,
          percentage: Number(percentage.toFixed(1)),
        };
      })
      .filter((d) => Math.abs(d.amount) > 0.01)
      .sort((a, b) => b.amount - a.amount);

    return breakdown.length > 0 ? breakdown : undefined;
  };

  const revenue: ProfitAndLossRow[] = [];
  const expenses: ProfitAndLossRow[] = [];

  for (const r of rows) {
    const debits = Number(r.totalDebits);
    const credits = Number(r.totalCredits);
    const divList = divisionMovementMap.get(r.accountId) || [];

    if (r.accountType === 'revenue') {
      const amount = credits - debits;
      if (Math.abs(amount) > 0.01) {
        revenue.push({
          ...r,
          amount,
          divisions: buildDivisionBreakdown(divList, amount, true),
        });
      }
    } else if (r.accountType === 'expense') {
      const amount = debits - credits;
      if (Math.abs(amount) > 0.01) {
        expenses.push({
          ...r,
          amount,
          divisions: buildDivisionBreakdown(divList, amount, false),
        });
      }
    }
  }

  const totalRevenue = revenue.reduce((s, r) => s + r.amount, 0);
  const totalExpenses = expenses.reduce((s, r) => s + r.amount, 0);
  const operatingExpenses = expenses.filter(
    (e) => e.accountCode !== '5120' && e.accountCode !== '5160',
  );
  const totalOperatingExpenses = operatingExpenses.reduce((s, r) => s + r.amount, 0);
  const directorRemuneration = expenses.find((e) => e.accountCode === '5120')?.amount ?? 0;
  const incomeTaxExpense = expenses.find((e) => e.accountCode === '5160')?.amount ?? 0;
  const operatingProfit = totalRevenue - totalOperatingExpenses;
  const netProfitBeforeTax = operatingProfit - directorRemuneration;
  const netProfit = totalRevenue - totalExpenses;

  return {
    revenue,
    totalRevenue,
    expenses,
    totalExpenses,
    operatingExpenses,
    totalOperatingExpenses,
    operatingProfit,
    directorRemuneration,
    netProfitBeforeTax,
    incomeTaxExpense,
    netProfit,
  };
}

export type ProfitAndLossByDivisionRow = {
  divisionId: string;
  divisionName: string;
  totalRevenue: number;
  totalIncome: number;
  totalOutstandingAr: number;
  totalExpenses: number;
  totalBadDebt: number;
  netProfit: number;
  marginPercent: number;
  distributionPercent: number;
};

/**
 * Returns revenue/income/AR/expenses/net profit grouped by division, for a given
 * period. Includes division margin % and group distribution %.
 * Sorted by totalRevenue descending (highest-earning division first).
 */
export async function getProfitAndLossByDivision(
  period?: string,
  startDate?: string,
  endDate?: string,
): Promise<ProfitAndLossByDivisionRow[]> {
  const range = resolvePeriodDateRange(period);
  const effectiveStart = startDate || range.startDate;
  const effectiveEnd = endDate || range.endDate;

  const entryConditions = [eq(journalEntries.status, 'posted')];
  if (period && !period.endsWith('-FY') && !/^\d{4}-\d{2}$/.test(period)) {
    entryConditions.push(eq(journalEntries.period, period));
  }
  if (effectiveStart) entryConditions.push(sql`${journalEntries.entryDate} >= ${effectiveStart}`);
  if (effectiveEnd) entryConditions.push(sql`${journalEntries.entryDate} <= ${effectiveEnd}`);

  const rows = await db
    .select({
      divisionId: journalEntries.divisionId,
      accountType: chartAccounts.type,
      accountCode: chartAccounts.code,
      accountName: chartAccounts.name,
      totalDebits: sql<string>`COALESCE(SUM(${journalLines.debit}::numeric), 0)`,
      totalCredits: sql<string>`COALESCE(SUM(${journalLines.credit}::numeric), 0)`,
    })
    .from(journalLines)
    .innerJoin(
      journalEntries,
      and(eq(journalLines.journalEntryId, journalEntries.id), ...entryConditions),
    )
    .innerJoin(chartAccounts, eq(journalLines.accountId, chartAccounts.id))
    .where(inArray(chartAccounts.type, ['revenue', 'expense']))
    .groupBy(journalEntries.divisionId, chartAccounts.type, chartAccounts.code, chartAccounts.name);

  // Fetch actual cash income collected per division
  const incomeConditions = [];
  if (effectiveStart) incomeConditions.push(sql`${income.date} >= ${effectiveStart}`);
  if (effectiveEnd) incomeConditions.push(sql`${income.date} <= ${effectiveEnd}`);

  const incomeRows = await db
    .select({
      divisionId: income.divisionId,
      totalIncome: sql<string>`COALESCE(SUM(${income.amount}::numeric), 0)`,
    })
    .from(income)
    .where(incomeConditions.length > 0 ? and(...incomeConditions) : undefined)
    .groupBy(income.divisionId);

  const incomeMap = new Map(incomeRows.map((i) => [i.divisionId, Number(i.totalIncome)]));

  const allDivisions = await db.select({ id: divisions.id, name: divisions.name }).from(divisions);
  const divisionNames = new Map(allDivisions.map((d) => [d.id, d.name]));

  const byDivision = new Map<
    string,
    { totalRevenue: number; totalExpenses: number; totalBadDebt: number }
  >();
  for (const r of rows) {
    const totals = byDivision.get(r.divisionId) ?? {
      totalRevenue: 0,
      totalExpenses: 0,
      totalBadDebt: 0,
    };
    const debits = Number(r.totalDebits);
    const credits = Number(r.totalCredits);
    if (r.accountType === 'revenue') {
      totals.totalRevenue += credits - debits;
    } else if (r.accountType === 'expense') {
      const amount = debits - credits;
      totals.totalExpenses += amount;
      if (r.accountCode === '5150' || r.accountName.toLowerCase().includes('bad debt')) {
        totals.totalBadDebt += amount;
      }
    }
    byDivision.set(r.divisionId, totals);
  }

  const groupTotalRevenue = Array.from(byDivision.values()).reduce(
    (sum, d) => sum + Math.max(0, d.totalRevenue),
    0,
  );

  const result: ProfitAndLossByDivisionRow[] = [];
  for (const [divisionId, totals] of byDivision) {
    if (Math.abs(totals.totalRevenue) < 0.01 && Math.abs(totals.totalExpenses) < 0.01) continue;
    const cashIncome = incomeMap.get(divisionId) ?? 0;
    const netProfit = totals.totalRevenue - totals.totalExpenses;
    const marginPercent = totals.totalRevenue > 0 ? (netProfit / totals.totalRevenue) * 100 : 0;
    const distributionPercent =
      groupTotalRevenue > 0 ? (totals.totalRevenue / groupTotalRevenue) * 100 : 0;
    const totalOutstandingAr = Math.max(0, totals.totalRevenue - cashIncome - totals.totalBadDebt);

    result.push({
      divisionId,
      divisionName: divisionNames.get(divisionId) ?? 'Unknown Division',
      totalRevenue: totals.totalRevenue,
      totalIncome: cashIncome,
      totalOutstandingAr,
      totalExpenses: totals.totalExpenses,
      totalBadDebt: totals.totalBadDebt,
      netProfit,
      marginPercent,
      distributionPercent,
    });
  }

  return result.sort((a, b) => b.totalRevenue - a.totalRevenue);
}

// ── Client Performance ────────────────────────────────────────────────────────

export type ClientPerformanceRow = {
  clientId: string;
  clientName: string;
  totalRevenue: number;
  totalCashCollected: number;
  totalOutstandingAr: number;
  marginPercent: number;
  distributionPercent: number;
  concentrationPercent: number;
  isHighRisk: boolean;
};

/**
 * Returns revenue, cash collected, outstanding AR balance & margin % per client.
 */
export async function getClientPerformance(
  period?: string,
  startDate?: string,
  endDate?: string,
): Promise<ClientPerformanceRow[]> {
  const range = resolvePeriodDateRange(period);
  const effectiveStart = startDate || range.startDate;
  const effectiveEnd = endDate || range.endDate;

  const allClients = await db.select().from(clients).where(eq(clients.isActive, true));

  // Invoiced total per client (excludes written_off, draft, void)
  const invoiceConditions = [
    inArray(invoices.status, ['issued', 'partially_paid', 'paid', 'overdue']),
  ];
  if (effectiveStart) invoiceConditions.push(sql`${invoices.invoiceDate} >= ${effectiveStart}`);
  if (effectiveEnd) invoiceConditions.push(sql`${invoices.invoiceDate} <= ${effectiveEnd}`);

  const invoicedRows = await db
    .select({
      clientId: invoices.clientId,
      totalInvoiced: sql<string>`COALESCE(SUM(${invoices.total}::numeric), 0)`,
    })
    .from(invoices)
    .where(and(...invoiceConditions))
    .groupBy(invoices.clientId);

  // Cash collected per client
  const paymentConditions = [];
  if (effectiveStart) paymentConditions.push(sql`${income.date} >= ${effectiveStart}`);
  if (effectiveEnd) paymentConditions.push(sql`${income.date} <= ${effectiveEnd}`);

  const paymentRows = await db
    .select({
      clientId: income.clientId,
      totalPaid: sql<string>`COALESCE(SUM(${income.amount}::numeric), 0)`,
    })
    .from(income)
    .where(paymentConditions.length > 0 ? and(...paymentConditions) : undefined)
    .groupBy(income.clientId);

  const invoicedMap = new Map<string, number>();
  for (const r of invoicedRows) {
    if (r.clientId) invoicedMap.set(r.clientId, Number(r.totalInvoiced));
  }

  const paymentMap = new Map<string, number>();
  for (const r of paymentRows) {
    if (r.clientId) paymentMap.set(r.clientId, Number(r.totalPaid));
  }

  // Credits applied to still-open invoices per client. Credits tied to a
  // 'paid' invoice are deliberately excluded — a credit note applied after
  // an invoice is already fully paid in cash doesn't reduce what the client
  // currently owes on OTHER open invoices; including it would understate
  // (or, summed with enough of them, even zero out) real outstanding AR.
  const creditConditions = [inArray(invoices.status, ['issued', 'partially_paid', 'overdue'])];
  if (effectiveStart)
    creditConditions.push(sql`${creditApplications.appliedAt} >= ${effectiveStart}::timestamp`);
  if (effectiveEnd)
    creditConditions.push(sql`${creditApplications.appliedAt} <= ${effectiveEnd}::timestamp`);

  const creditRows = await db
    .select({
      clientId: invoices.clientId,
      totalCredited: sql<string>`COALESCE(SUM(${creditApplications.amount}::numeric), 0)`,
    })
    .from(creditApplications)
    .innerJoin(invoices, eq(invoices.id, creditApplications.invoiceId))
    .where(and(...creditConditions))
    .groupBy(invoices.clientId);

  const creditMap = new Map<string, number>();
  for (const r of creditRows) {
    if (r.clientId) creditMap.set(r.clientId, Number(r.totalCredited));
  }

  let groupTotalRevenue = 0;
  for (const amount of invoicedMap.values()) {
    groupTotalRevenue += amount;
  }

  const result: ClientPerformanceRow[] = [];
  for (const client of allClients) {
    const rev = invoicedMap.get(client.id) || 0;
    const collected = paymentMap.get(client.id) || 0;
    const credited = creditMap.get(client.id) || 0;
    const ar = Math.max(0, rev - collected - credited);

    if (rev === 0 && collected === 0) continue;

    const distributionPercent = groupTotalRevenue > 0 ? (rev / groupTotalRevenue) * 100 : 0;
    const concentrationPercent = distributionPercent;
    const isHighRisk = concentrationPercent > 25;
    const marginPercent = rev > 0 ? (collected / rev) * 100 : 0;

    result.push({
      clientId: client.id,
      clientName: client.name,
      totalRevenue: rev,
      totalCashCollected: collected,
      totalOutstandingAr: ar,
      marginPercent: Math.min(100, marginPercent),
      distributionPercent,
      concentrationPercent,
      isHighRisk,
    });
  }

  return result.sort((a, b) => b.totalRevenue - a.totalRevenue);
}

// ── General Ledger ────────────────────────────────────────────────────────────

export type GeneralLedgerRow = {
  id: string;
  entryNumber: string;
  entryDate: string;
  description: string | null;
  accountId: string;
  accountCode: string;
  accountName: string;
  accountType: string;
  debit: number;
  credit: number;
  lineDescription: string | null;
  sourceModule: string | null;
  sourceDocumentNumber: string | null;
};

/**
 * Returns general ledger lines with account info, for a date range and/or account.
 * Ordered by date, then entry number.
 */
export async function getGeneralLedger({
  startDate,
  endDate,
  accountId,
  divisionId,
  page = 1,
  pageSize = 50,
}: {
  startDate?: string;
  endDate?: string;
  accountId?: string;
  divisionId?: string;
  page?: number;
  pageSize?: number;
} = {}) {
  const conditions = [eq(journalEntries.status, 'posted')];
  if (startDate) conditions.push(sql`${journalEntries.entryDate} >= ${startDate}`);
  if (endDate) conditions.push(sql`${journalEntries.entryDate} <= ${endDate}`);
  if (accountId) conditions.push(eq(journalLines.accountId, accountId));
  if (divisionId) conditions.push(eq(journalEntries.divisionId, divisionId));

  const where = and(...conditions);

  const [countResult] = await db
    .select({ count: sql<number>`count(*)::int` })
    .from(journalLines)
    .innerJoin(journalEntries, eq(journalLines.journalEntryId, journalEntries.id))
    .where(where);

  const rows = await db
    .select({
      id: journalLines.id,
      entryNumber: journalEntries.entryNumber,
      entryDate: journalEntries.entryDate,
      description: journalEntries.description,
      accountId: journalLines.accountId,
      accountCode: chartAccounts.code,
      accountName: chartAccounts.name,
      accountType: chartAccounts.type,
      debit: sql<string>`COALESCE(${journalLines.debit}, '0')`,
      credit: sql<string>`COALESCE(${journalLines.credit}, '0')`,
      lineDescription: journalLines.description,
      sourceModule: journalEntries.sourceModule,
      sourceDocumentNumber: journalEntries.sourceDocumentNumber,
    })
    .from(journalLines)
    .innerJoin(journalEntries, eq(journalLines.journalEntryId, journalEntries.id))
    .innerJoin(chartAccounts, eq(journalLines.accountId, chartAccounts.id))
    .where(where)
    .orderBy(desc(journalEntries.entryDate), desc(journalEntries.entryNumber))
    .offset((page - 1) * pageSize)
    .limit(pageSize);

  return {
    data: rows.map((r) => ({
      ...r,
      debit: Number(r.debit),
      credit: Number(r.credit),
    })),
    total: countResult?.count ?? 0,
    page,
    pageSize,
  };
}

export type MonthlyLedgerSummary = {
  month: string;
  count: number;
  totalDebits: number;
  totalCredits: number;
};

/**
 * Returns a monthly summary of ledger entries for a given financial year.
 */
export async function getLedgerMonthlySummaries(
  year: number,
  accountId?: string,
): Promise<MonthlyLedgerSummary[]> {
  const conditions = [
    eq(journalEntries.status, 'posted'),
    sql`${journalEntries.period} >= ${`${year}-03`}`,
    sql`${journalEntries.period} <= ${`${year + 1}-02`}`,
  ];

  if (accountId) conditions.push(eq(journalLines.accountId, accountId));

  const result = await db
    .select({
      month: journalEntries.period,
      count: sql<number>`count(*)::int`,
      totalDebits: sql<number>`COALESCE(SUM(${journalLines.debit}), 0)::numeric`,
      totalCredits: sql<number>`COALESCE(SUM(${journalLines.credit}), 0)::numeric`,
    })
    .from(journalLines)
    .innerJoin(journalEntries, eq(journalLines.journalEntryId, journalEntries.id))
    .where(and(...conditions))
    .groupBy(journalEntries.period)
    .orderBy(desc(journalEntries.period));

  return result.map((r) => ({
    month: r.month,
    count: r.count,
    totalDebits: Number(r.totalDebits),
    totalCredits: Number(r.totalCredits),
  }));
}

// ── Accounting Overview ───────────────────────────────────────────────────────

export type AccountingOverview = {
  totalAccounts: number;
  totalPostedEntries: number;
  totalDraftEntries: number;
  currentPeriod: string | null;
  currentPeriodStatus: string | null;
};

/**
 * Returns summary stats for the accounting overview page.
 */
export async function getAccountingOverview(): Promise<AccountingOverview> {
  const [accountCount] = await db
    .select({ count: sql<number>`count(*)::int` })
    .from(chartAccounts)
    .where(eq(chartAccounts.isActive, true));

  const [postedCount] = await db
    .select({ count: sql<number>`count(*)::int` })
    .from(journalEntries)
    .where(eq(journalEntries.status, 'posted'));

  const [draftCount] = await db
    .select({ count: sql<number>`count(*)::int` })
    .from(journalEntries)
    .where(eq(journalEntries.status, 'draft'));

  const period = await getCurrentOpenPeriod();

  return {
    totalAccounts: accountCount?.count ?? 0,
    totalPostedEntries: postedCount?.count ?? 0,
    totalDraftEntries: draftCount?.count ?? 0,
    currentPeriod: period?.period ?? null,
    currentPeriodStatus: period?.status ?? null,
  };
}

// ── Period Management ────────────────────────────────────────────────────────

/**
 * Creates a new open period or returns the existing one.
 */
export async function ensureOpenPeriod(period: string, tx?: any) {
  const client = tx || db;
  const [existing] = await client
    .select()
    .from(accountingPeriods)
    .where(eq(accountingPeriods.period, period))
    .limit(1);

  if (existing) return existing;

  const [created] = await client
    .insert(accountingPeriods)
    .values({ period, status: 'open' })
    .onConflictDoNothing()
    .returning();

  if (!created) {
    const [fallback] = await client
      .select()
      .from(accountingPeriods)
      .where(eq(accountingPeriods.period, period))
      .limit(1);
    return fallback;
  }

  return created;
}

export type PeriodRecord = {
  status: 'open' | 'closed' | 'locked';
  closedAt: Date | null;
  lockedAt: Date | null;
};

/**
 * Returns the accounting period record (status, closedAt, lockedAt) or null if none exists.
 */
export async function getPeriodRecord(period: string, tx?: any): Promise<PeriodRecord | null> {
  const client = tx || db;
  const [row] = await client
    .select({
      status: accountingPeriods.status,
      closedAt: accountingPeriods.closedAt,
      lockedAt: accountingPeriods.lockedAt,
    })
    .from(accountingPeriods)
    .where(eq(accountingPeriods.period, period))
    .limit(1);

  return row ?? null;
}

/**
 * Closes a period (prevents new journal entries).
 * Never downgrades an already-locked period back to 'closed'.
 */
export async function closePeriod(period: string, closedBy: string, tx?: any) {
  const client = tx || db;
  await ensureOpenPeriod(period, client);
  await client
    .update(accountingPeriods)
    .set({
      status: 'closed',
      closedAt: new Date(),
      closedBy,
      updatedAt: new Date(),
    })
    .where(and(eq(accountingPeriods.period, period), sql`${accountingPeriods.status} != 'locked'`));
}

/**
 * Locks a period permanently (cannot be reopened).
 * Requires the period to be 'closed' first; idempotent if already 'locked'.
 */
export async function lockPeriod(period: string, lockedBy: string, tx?: any) {
  const client = tx || db;
  const existing = await ensureOpenPeriod(period, client);
  if (existing.status === 'locked') {
    return;
  }
  if (existing.status !== 'closed') {
    throw new Error(`Accounting period ${period} must be closed before it can be locked.`);
  }
  const updated = await client
    .update(accountingPeriods)
    .set({
      status: 'locked',
      lockedAt: new Date(),
      lockedBy,
      updatedAt: new Date(),
    })
    .where(and(eq(accountingPeriods.period, period), eq(accountingPeriods.status, 'closed')))
    .returning({ id: accountingPeriods.id });

  if (updated.length === 0) {
    const [latest] = await client
      .select({ status: accountingPeriods.status })
      .from(accountingPeriods)
      .where(eq(accountingPeriods.period, period))
      .limit(1);
    if (latest?.status === 'locked') {
      return;
    }
    throw new Error(`Accounting period ${period} must be closed before it can be locked.`);
  }
}

/**
 * Reopens a closed period (not locked).
 */
export async function reopenPeriod(period: string, tx?: any) {
  const client = tx || db;
  const updated = await client
    .update(accountingPeriods)
    .set({
      status: 'open',
      closedAt: null,
      closedBy: null,
      updatedAt: new Date(),
    })
    .where(and(eq(accountingPeriods.period, period), ne(accountingPeriods.status, 'locked')))
    .returning({ id: accountingPeriods.id });

  if (updated.length === 0) {
    const [existing] = await client
      .select({ status: accountingPeriods.status })
      .from(accountingPeriods)
      .where(eq(accountingPeriods.period, period))
      .limit(1);
    if (existing?.status === 'locked') {
      throw new Error(`Accounting period ${period} is permanently locked and cannot be reopened.`);
    }
  }
}

export type UnpostedInvoiceReconciliationRow = {
  id: string;
  documentNumber: string;
  invoiceDate: string;
  status: string;
  total: number;
};

/**
 * Start of FY2026/27 when the PMG-Hub double-entry General Ledger went live.
 * Pre-cutover historical archive rows (e.g. FY2025/26 Zoho Books imports)
 * are excluded from unposted GL reconciliation sweeps so they never trigger
 * false-positive unposted warnings on /accounting.
 */
export const GL_CUTOVER_DATE = '2026-03-01';

/**
 * Sweeps for active invoices (issued, partially_paid, overdue, paid, written_off)
 * that have 0 debits/credits posted in the general ledger.
 */
export async function getUnpostedInvoicesReconciliation(): Promise<
  UnpostedInvoiceReconciliationRow[]
> {
  const result = await db.execute(sql`
    SELECT
      i.id,
      i.document_number AS "documentNumber",
      i.invoice_date::text AS "invoiceDate",
      i.status,
      CAST(i.total AS NUMERIC) AS total
    FROM invoices i
    LEFT JOIN journal_entries je ON je.source_table = 'invoices' AND je.source_id = i.id
    LEFT JOIN journal_lines jl ON jl.journal_entry_id = je.id
    WHERE i.status IN ('paid', 'written_off', 'issued', 'partially_paid', 'overdue')
      AND i.invoice_date >= ${GL_CUTOVER_DATE}
    GROUP BY i.id, i.document_number, i.invoice_date, i.status, i.total
    HAVING COALESCE(SUM(jl.debit), 0) = 0 AND COALESCE(SUM(jl.credit), 0) = 0
  `);

  return (result.rows as any[]).map((r) => ({
    id: String(r.id),
    documentNumber: String(r.documentNumber),
    invoiceDate: String(r.invoiceDate),
    status: String(r.status),
    total: Number(r.total),
  }));
}

export type UnpostedPaymentReconciliationRow = {
  id: string;
  date: string;
  description: string | null;
  amount: number;
};

/**
 * Sweeps for recorded cash payments (`income`) that have no posted journal entry
 * in the general ledger, preventing silent AR/Cash drift.
 */
export async function getUnpostedPaymentsReconciliation(): Promise<
  UnpostedPaymentReconciliationRow[]
> {
  const result = await db.execute(sql`
    SELECT i.id, i.date::text AS date, i.description, CAST(i.amount AS NUMERIC) AS amount
    FROM income i
    WHERE i.date >= ${GL_CUTOVER_DATE}
      AND NOT EXISTS (
        SELECT 1 FROM journal_entries je
        WHERE je.source_table = 'income' AND je.source_id = i.id AND je.status = 'posted'
      )
    ORDER BY i.date ASC
  `);

  return (result.rows as any[]).map((r) => ({
    id: String(r.id),
    date: String(r.date),
    description: r.description ? String(r.description) : null,
    amount: Number(r.amount),
  }));
}

export type UnpostedExpenseReconciliationRow = {
  id: string;
  date: string;
  category: string;
  description: string | null;
  amount: number;
  divisionId: string;
};

/**
 * Sweeps for recorded expenses (`expenses`) that have no posted journal entry
 * in the general ledger, preventing silent Expense/Cash drift.
 */
export async function getUnpostedExpensesReconciliation(): Promise<
  UnpostedExpenseReconciliationRow[]
> {
  const result = await db.execute(sql`
    SELECT
      e.id,
      e.date::text AS date,
      e.category,
      e.description,
      CAST(e.amount AS NUMERIC) AS amount,
      e.division_id AS "divisionId"
    FROM expenses e
    WHERE e.date >= ${GL_CUTOVER_DATE}
      AND NOT EXISTS (
        SELECT 1 FROM journal_entries je
        WHERE je.source_table = 'expenses' AND je.source_id = e.id AND je.status = 'posted'
      )
    ORDER BY e.date ASC
  `);

  return (result.rows as any[]).map((r) => ({
    id: String(r.id),
    date: String(r.date),
    category: String(r.category),
    description: r.description ? String(r.description) : null,
    amount: Number(r.amount),
    divisionId: String(r.divisionId),
  }));
}

// ── Annual Financial Statements (AFS) ─────────────────────────────────────────

export type AfsNoteRow = {
  label: string;
  amount: number;
  code?: string;
};

export type AfsComparativeAmount = {
  current: number;
  prior: number;
};

export type AfsDivisionBuildUpRow = {
  divisionId: string;
  divisionName: string;
  current: number;
  prior: number;
};

export type AnnualFinancialStatementsResult = {
  generalInfo: {
    companyName: string;
    registrationNumber: string;
    taxReferenceNumber: string;
    registeredAddress: string;
    postalAddress: string;
    directorName: string;
    financialYearEnd: string;
    currentYearLabel: string;
    priorYearLabel: string;
  };
  directorsReport: {
    principalActivities: string;
    financialResultsSummary: string;
    goingConcernStatement: string;
    eventsAfterReportingPeriod: string;
    businessActivities: {
      revenue: AfsComparativeAmount;
      operatingProfit: AfsComparativeAmount;
      netProfit: AfsComparativeAmount;
      totalAssets: AfsComparativeAmount;
      totalLiabilities: AfsComparativeAmount;
    };
    divisionBreakdown: AfsDivisionBuildUpRow[];
  };
  statementOfPosition: {
    assets: BalanceSheetAccountRow[];
    totalAssets: AfsComparativeAmount;
    liabilities: BalanceSheetAccountRow[];
    totalLiabilities: AfsComparativeAmount;
    equity: BalanceSheetAccountRow[];
    totalEquity: AfsComparativeAmount;
    totalLiabilitiesAndEquity: AfsComparativeAmount;
  };
  statementOfProfitLoss: {
    revenue: AfsComparativeAmount;
    divisionBreakdown: AfsDivisionBuildUpRow[];
    depreciation: AfsComparativeAmount;
    employeeBenefits: AfsComparativeAmount;
    expenses: ProfitAndLossRow[];
    totalExpenses: AfsComparativeAmount;
    operatingProfit: AfsComparativeAmount;
    investmentRevenues: AfsComparativeAmount;
    financeCosts: AfsComparativeAmount;
    profitBeforeTax: AfsComparativeAmount;
    incomeTaxExpense: AfsComparativeAmount;
    netProfit: AfsComparativeAmount;
  };
  statementOfChangesInEquity: {
    priorYearStartLabel: string;
    priorYearEndLabel: string;
    currentYearEndLabel: string;
    shareCapital: number;
    priorOpeningRetained: number;
    priorNetProfit: number;
    priorClosingRetained: number;
    currentOpeningRetained: number;
    currentNetProfit: number;
    currentClosingRetained: number;
    totalClosingEquity: number;
  };
  statementOfCashFlows: {
    current: CashFlowResult;
    prior: CashFlowResult;
  };
  detailedIncomeStatement: {
    revenue: AfsComparativeAmount;
    divisionBreakdown: AfsDivisionBuildUpRow[];
    expenses: ProfitAndLossRow[];
    totalExpenses: AfsComparativeAmount;
    operatingProfit: AfsComparativeAmount;
    financeCosts: AfsComparativeAmount;
    profitBeforeTax: AfsComparativeAmount;
    incomeTaxExpense: AfsComparativeAmount;
    netProfit: AfsComparativeAmount;
  };
  notes: {
    note1BasisOfPreparation: string;
    note2RevenueBreakdown: AfsNoteRow[];
    note3OperatingExpenses: AfsNoteRow[];
    note4TradeReceivables: {
      grossReceivables: number;
      allowanceForBadDebts: number;
      netReceivables: number;
    };
    note5CashAndCashEquivalents: AfsNoteRow[];
    note6TradeAndOtherPayables: {
      tradePayables: number;
      clientCredits: number;
      totalPayables: number;
    };
  };
};

/**
 * Returns a complete Annual Financial Statements (AFS) package for CIPC & IFRS compliance
 * featuring comparative 2-column figures (Current FY vs Prior FY) and divisional revenue build-ups.
 */
export async function getAnnualFinancialStatements(
  period?: string,
  divisionId?: string,
  startDate?: string,
  endDate?: string,
): Promise<AnnualFinancialStatementsResult> {
  const currentYearNum = new Date().getFullYear();
  const nowMonth = new Date().getMonth() + 1;
  const defaultFyNum = nowMonth >= 3 ? currentYearNum + 1 : currentYearNum;

  const targetYearNum = period ? parseInt(period.split('-')[0] ?? '', 10) : defaultFyNum;
  const priorYearNum = targetYearNum - 1;

  const currentPeriodKey = `${targetYearNum}-FY`;
  const priorPeriodKey = `${priorYearNum}-FY`;

  const [
    orgSettings,
    balanceSheet,
    pnl,
    cashFlow,
    pnlDivisions,
    priorBalanceSheet,
    priorPnl,
    priorCashFlow,
    priorPnlDivisions,
    allDivList,
  ] = await Promise.all([
    getOrganisationSettings(),
    getBalanceSheet(currentPeriodKey, divisionId, startDate, endDate),
    getProfitAndLoss(currentPeriodKey, divisionId, startDate, endDate),
    getCashFlowStatement(currentPeriodKey, divisionId, startDate, endDate),
    getProfitAndLossByDivision(currentPeriodKey, startDate, endDate),
    getBalanceSheet(priorPeriodKey, divisionId),
    getProfitAndLoss(priorPeriodKey, divisionId),
    getCashFlowStatement(priorPeriodKey, divisionId),
    getProfitAndLossByDivision(priorPeriodKey),
    db.select().from(divisions),
  ]);

  const currentYearLabel = String(targetYearNum);
  const priorYearLabel = String(priorYearNum);
  const financialYearEndLabel = `28 February ${targetYearNum}`;

  const street = orgSettings?.addressStreet || '285 ERASMUS AVENUE, RASLOUW AH';
  const city = orgSettings?.addressCity || 'CENTURION';
  const postal = orgSettings?.addressPostal || '0157';
  const province = orgSettings?.addressProvince || 'GAUTENG';
  const regAddress = `${street}, ${city}, ${province}, ${postal}`;

  // Division revenue build-up
  const targetDivisions = divisionId ? allDivList.filter((d) => d.id === divisionId) : allDivList;
  const priorDivMap = new Map<string, number>();
  for (const d of priorPnlDivisions) {
    priorDivMap.set(d.divisionId, d.totalRevenue);
  }

  const divisionBreakdown: AfsDivisionBuildUpRow[] = targetDivisions.map((div) => {
    const curDiv = pnlDivisions.find((d) => d.divisionId === div.id);
    return {
      divisionId: div.id,
      divisionName: div.name,
      current: curDiv?.totalRevenue || 0,
      prior: priorDivMap.get(div.id) || 0,
    };
  });

  // Calculate equity movements (including 3040 Dividends Declared contra-equity)
  const openingShareCapital = 100.0;
  const priorNetProfit = priorPnl.netProfit;
  const currentNetProfit = pnl.netProfit;
  const priorDividendsDeclared = Math.abs(
    priorBalanceSheet.equity.find((e) => e.accountCode === '3040')?.amount ?? 0,
  );
  const currentDividendsDeclared = Math.abs(
    balanceSheet.equity.find((e) => e.accountCode === '3040')?.amount ?? 0,
  );
  const priorOpeningRetained = 0;
  const priorClosingRetained = priorOpeningRetained + priorNetProfit - priorDividendsDeclared;
  const currentOpeningRetained = priorClosingRetained;
  const currentClosingRetained =
    currentOpeningRetained + currentNetProfit - currentDividendsDeclared;

  // Income Tax Expense (5160) & Interest / Investment Revenues (4030)
  const currentIncomeTax = pnl.expenses.find((e) => e.accountCode === '5160')?.amount ?? 0;
  const priorIncomeTax = priorPnl.expenses.find((e) => e.accountCode === '5160')?.amount ?? 0;
  const currentProfitBeforeTax = pnl.netProfit + currentIncomeTax;
  const priorProfitBeforeTax = priorPnl.netProfit + priorIncomeTax;
  const currentInterestIncome = pnl.revenue.find((r) => r.accountCode === '4030')?.amount ?? 0;
  const priorInterestIncome = priorPnl.revenue.find((r) => r.accountCode === '4030')?.amount ?? 0;
  const currentOperatingProfit = currentProfitBeforeTax - currentInterestIncome;
  const priorOperatingProfit = priorProfitBeforeTax - priorInterestIncome;

  // Notes data
  const revenueNotes: AfsNoteRow[] = divisionBreakdown.map((div) => ({
    label: `Revenue — ${div.divisionName}`,
    amount: div.current,
  }));

  const expenseNotes: AfsNoteRow[] = pnl.expenses.map((exp) => ({
    code: exp.accountCode,
    label: exp.accountName,
    amount: exp.amount,
  }));

  const cashNotes: AfsNoteRow[] = balanceSheet.assets
    .filter(
      (a) =>
        a.accountCode.startsWith('10') ||
        a.accountName.toLowerCase().includes('bank') ||
        a.accountName.toLowerCase().includes('cash') ||
        a.accountName.toLowerCase().includes('savings'),
    )
    .map((a) => ({ code: a.accountCode, label: a.accountName, amount: a.amount }));

  const arAsset = balanceSheet.assets.find(
    (a) => a.accountName.toLowerCase().includes('receivable') || a.accountCode === '1100',
  );
  const badDebtExp = pnl.expenses.find(
    (e) => e.accountName.toLowerCase().includes('bad debt') || e.accountCode === '5150',
  );
  const grossAR = (arAsset?.amount || 0) + (badDebtExp?.amount || 0);
  const allowanceAR = badDebtExp?.amount || 0;

  const clientCreditsLiability = balanceSheet.liabilities.find(
    (l) => l.accountName.toLowerCase().includes('credit') || l.accountCode === '2200',
  );
  const otherPayables = balanceSheet.totalLiabilities - (clientCreditsLiability?.amount || 0);

  return {
    generalInfo: {
      companyName: orgSettings?.companyName || 'PLAYHOUSE MEDIA GROUP (PTY) LTD',
      registrationNumber: orgSettings?.registrationNumber || '2023/683669/07',
      taxReferenceNumber: orgSettings?.vatNumber || '9876543210',
      registeredAddress: regAddress,
      postalAddress: regAddress,
      directorName: 'JACOB CHADEMWIRI',
      financialYearEnd: financialYearEndLabel,
      currentYearLabel,
      priorYearLabel,
    },
    directorsReport: {
      principalActivities:
        'Software development, digital agency services, domain & hosting solutions, and professional technology consulting.',
      financialResultsSummary: `The corporate net operating financial result for FY${targetYearNum} reflects a Net Operating Profit of R ${pnl.netProfit.toLocaleString('en-ZA', { minimumFractionDigits: 2 })} on Total Sales Revenue of R ${pnl.totalRevenue.toLocaleString('en-ZA', { minimumFractionDigits: 2 })}.`,
      goingConcernStatement:
        'The directors believe that the company has adequate financial resources to continue in operation for the foreseeable future and accordingly the annual financial statements have been prepared on a going concern basis.',
      eventsAfterReportingPeriod:
        'The directors are not aware of any material matter or circumstance arising since the end of the financial year that would significantly impact these financial statements.',
      businessActivities: {
        revenue: { current: pnl.totalRevenue, prior: priorPnl.totalRevenue },
        operatingProfit: { current: currentOperatingProfit, prior: priorOperatingProfit },
        netProfit: { current: pnl.netProfit, prior: priorPnl.netProfit },
        totalAssets: { current: balanceSheet.totalAssets, prior: priorBalanceSheet.totalAssets },
        totalLiabilities: {
          current: balanceSheet.totalLiabilities,
          prior: priorBalanceSheet.totalLiabilities,
        },
      },
      divisionBreakdown,
    },
    statementOfPosition: {
      assets: balanceSheet.assets,
      totalAssets: { current: balanceSheet.totalAssets, prior: priorBalanceSheet.totalAssets },
      liabilities: balanceSheet.liabilities,
      totalLiabilities: {
        current: balanceSheet.totalLiabilities,
        prior: priorBalanceSheet.totalLiabilities,
      },
      equity: balanceSheet.equity,
      totalEquity: { current: balanceSheet.totalEquity, prior: priorBalanceSheet.totalEquity },
      totalLiabilitiesAndEquity: {
        current: balanceSheet.totalLiabilitiesAndEquity,
        prior: priorBalanceSheet.totalLiabilitiesAndEquity,
      },
    },
    statementOfProfitLoss: {
      revenue: { current: pnl.totalRevenue, prior: priorPnl.totalRevenue },
      divisionBreakdown,
      depreciation: {
        current:
          pnl.expenses.find((e) => e.accountName.toLowerCase().includes('depreciation'))?.amount ||
          0,
        prior:
          priorPnl.expenses.find((e) => e.accountName.toLowerCase().includes('depreciation'))
            ?.amount || 0,
      },
      employeeBenefits: {
        current: pnl.expenses
          .filter(
            (e) =>
              e.accountName.toLowerCase().includes('staff') ||
              e.accountName.toLowerCase().includes('salary') ||
              e.accountName.toLowerCase().includes('remuneration'),
          )
          .reduce((s, e) => s + e.amount, 0),
        prior: priorPnl.expenses
          .filter(
            (e) =>
              e.accountName.toLowerCase().includes('staff') ||
              e.accountName.toLowerCase().includes('salary') ||
              e.accountName.toLowerCase().includes('remuneration'),
          )
          .reduce((s, e) => s + e.amount, 0),
      },
      expenses: pnl.expenses,
      totalExpenses: { current: pnl.totalExpenses, prior: priorPnl.totalExpenses },
      operatingProfit: { current: currentOperatingProfit, prior: priorOperatingProfit },
      investmentRevenues: {
        current: currentInterestIncome,
        prior: priorInterestIncome,
      },
      financeCosts: { current: 0, prior: 0 },
      profitBeforeTax: { current: currentProfitBeforeTax, prior: priorProfitBeforeTax },
      incomeTaxExpense: { current: currentIncomeTax, prior: priorIncomeTax },
      netProfit: { current: pnl.netProfit, prior: priorPnl.netProfit },
    },
    statementOfChangesInEquity: {
      priorYearStartLabel: `1 March ${priorYearNum - 1}`,
      priorYearEndLabel: `28 February ${priorYearNum}`,
      currentYearEndLabel: `28 February ${targetYearNum}`,
      shareCapital: openingShareCapital,
      priorOpeningRetained,
      priorNetProfit,
      priorClosingRetained,
      currentOpeningRetained,
      currentNetProfit,
      currentClosingRetained,
      totalClosingEquity: balanceSheet.totalEquity,
    },
    statementOfCashFlows: {
      current: cashFlow,
      prior: priorCashFlow,
    },
    detailedIncomeStatement: {
      revenue: { current: pnl.totalRevenue, prior: priorPnl.totalRevenue },
      divisionBreakdown,
      expenses: pnl.expenses,
      totalExpenses: { current: pnl.totalExpenses, prior: priorPnl.totalExpenses },
      operatingProfit: { current: currentOperatingProfit, prior: priorOperatingProfit },
      financeCosts: { current: 0, prior: 0 },
      profitBeforeTax: { current: currentProfitBeforeTax, prior: priorProfitBeforeTax },
      incomeTaxExpense: { current: currentIncomeTax, prior: priorIncomeTax },
      netProfit: { current: pnl.netProfit, prior: priorPnl.netProfit },
    },
    notes: {
      note1BasisOfPreparation:
        'The annual financial statements have been prepared in accordance with International Financial Reporting Standards for Small and Medium-sized Entities (IFRS for SMEs) and the South African Companies Act No. 71 of 2008. The financial statements have been prepared on the historical cost basis and incorporate the principal accounting policies set out below.',
      note2RevenueBreakdown:
        revenueNotes.length > 0
          ? revenueNotes
          : [{ label: 'Gross Sales Revenue', amount: pnl.totalRevenue }],
      note3OperatingExpenses: expenseNotes,
      note4TradeReceivables: {
        grossReceivables: grossAR,
        allowanceForBadDebts: allowanceAR,
        netReceivables: arAsset?.amount || 0,
      },
      note5CashAndCashEquivalents:
        cashNotes.length > 0
          ? cashNotes
          : [{ label: 'Main Bank Account Balance', amount: cashFlow.endingCashBalance }],
      note6TradeAndOtherPayables: {
        tradePayables: Math.max(0, otherPayables),
        clientCredits: clientCreditsLiability?.amount || 0,
        totalPayables: balanceSheet.totalLiabilities,
      },
    },
  };
}
