import { db } from '../client';
import {
  expenses,
  expenseDrafts,
  divisions,
  clients,
  expenseCategories,
  chartAccounts,
} from '../schema/index';
import type { ExpenseCategory } from '../schema/expense-categories';
import { sql, eq, desc, asc, and } from 'drizzle-orm';

export type ExpenseRow = {
  id: string;
  date: string; // ISO date string e.g. "2026-03-15"
  divisionId: string;
  divisionName: string;
  clientId: string | null;
  clientName: string | null;
  category: string;
  description: string | null;
  amount: string; // numeric from DB - caller converts with Number()
  receiptUrl?: string | null;
  receiptFileName?: string | null;
  receiptFileSize?: string | null;
  createdAt: Date;
  updatedAt: Date | null;
};

/**
 * Returns all expense rows joined to divisions (INNER),
 * with optional filters for divisionId, category, and month (YYYY-MM),
 * sorted by date DESC.
 */
export async function getAllExpenses(
  filters?: {
    divisionId?: string;
    category?: string;
    clientId?: string;
    month?: string;
    year?: number;
    startDate?: string;
    endDate?: string;
  },
  pageObj?: { page: number; pageSize: number },
): Promise<{ data: ExpenseRow[]; total: number; sum: number }> {
  const conditions = [];
  if (filters?.divisionId) {
    conditions.push(eq(expenses.divisionId, filters.divisionId));
  }
  if (filters?.category) {
    conditions.push(eq(expenses.category, filters.category));
  }
  if (filters?.clientId) {
    if (filters.clientId === 'unassigned') {
      conditions.push(sql`${expenses.clientId} IS NULL`);
    } else {
      conditions.push(eq(expenses.clientId, filters.clientId));
    }
  }
  if (filters?.month) {
    conditions.push(sql`TO_CHAR(${expenses.date}, 'YYYY-MM') = ${filters.month}`);
  }
  if (filters?.year) {
    conditions.push(
      sql`${expenses.date} >= ${`${filters.year}-03-01`}`,
      sql`${expenses.date} < ${`${filters.year + 1}-03-01`}`,
    );
  }
  if (filters?.startDate) {
    conditions.push(sql`${expenses.date} >= ${filters.startDate}`);
  }
  if (filters?.endDate) {
    conditions.push(sql`${expenses.date} <= ${filters.endDate}`);
  }

  const query = db
    .select({
      id: expenses.id,
      date: sql<string>`${expenses.date}::text`,
      divisionId: expenses.divisionId,
      divisionName: divisions.name,
      clientId: expenses.clientId,
      clientName: sql<
        string | null
      >`COALESCE(NULLIF(${clients.businessName}, ''), ${clients.name})`,
      category: expenses.category,
      description: expenses.description,
      amount: expenses.amount,
      receiptUrl: expenses.receiptUrl,
      receiptFileName: expenses.receiptFileName,
      receiptFileSize: expenses.receiptFileSize,
      createdAt: expenses.createdAt,
      updatedAt: expenses.updatedAt,
    })
    .from(expenses)
    .innerJoin(divisions, eq(expenses.divisionId, divisions.id))
    .leftJoin(clients, eq(expenses.clientId, clients.id))
    .orderBy(desc(expenses.date));

  let finalQuery = conditions.length > 0 ? query.where(and(...conditions)) : query;

  const countQuery = db
    .select({
      count: sql<number>`count(*)::int`,
      sum: sql<number>`COALESCE(SUM(${expenses.amount}), 0)::numeric`,
    })
    .from(expenses);
  if (conditions.length > 0) countQuery.where(and(...conditions));

  const [totalRes] = await countQuery;
  const total = totalRes?.count ?? 0;
  const sumAmount = Number(totalRes?.sum ?? 0);

  if (pageObj) {
    finalQuery = finalQuery
      .limit(pageObj.pageSize)
      .offset((pageObj.page - 1) * pageObj.pageSize) as any;
  }

  const data = await finalQuery;
  return { data, total, sum: sumAmount };
}

/**
 * Returns a single expense row by id (with division joined),
 * or null if no row with that id exists.
 */
export async function getExpenseById(id: string): Promise<ExpenseRow | null> {
  const result = await db
    .select({
      id: expenses.id,
      date: sql<string>`${expenses.date}::text`,
      divisionId: expenses.divisionId,
      divisionName: divisions.name,
      clientId: expenses.clientId,
      clientName: clients.name,
      category: expenses.category,
      description: expenses.description,
      amount: expenses.amount,
      receiptUrl: expenses.receiptUrl,
      receiptFileName: expenses.receiptFileName,
      receiptFileSize: expenses.receiptFileSize,
      createdAt: expenses.createdAt,
      updatedAt: expenses.updatedAt,
    })
    .from(expenses)
    .innerJoin(divisions, eq(expenses.divisionId, divisions.id))
    .leftJoin(clients, eq(expenses.clientId, clients.id))
    .where(eq(expenses.id, id));

  return result[0] ?? null;
}

/**
 * Returns distinct YYYY-MM strings for months that have at least one expense
 * entry, sorted ascending.
 */
export async function getDistinctExpenseMonths(): Promise<string[]> {
  const result = await db
    .selectDistinct({
      month: sql<string>`TO_CHAR(${expenses.date}, 'YYYY-MM')`,
    })
    .from(expenses)
    .orderBy(sql`TO_CHAR(${expenses.date}, 'YYYY-MM') ASC`);

  return result.map((r) => r.month);
}

const CORE_EXPENSE_CATEGORIES = ['Director Salary', 'Bank Charges'] as const;

export async function ensureCoreExpenseCategories(): Promise<void> {
  try {
    for (const name of CORE_EXPENSE_CATEGORIES) {
      await db
        .insert(expenseCategories)
        .values({ name })
        .onConflictDoNothing({ target: expenseCategories.name });
    }
  } catch {
    // Non-fatal in test mocks or read-only contexts
  }
}

export type ExpenseCategoryWithAccount = {
  id: string;
  name: string;
  chartAccountId: string | null;
  chartAccountCode: string | null;
  chartAccountName: string | null;
};

/**
 * Returns all expense categories ordered by name ascending,
 * with their optional mapped GL chart account.
 */
export async function getAllExpenseCategories(): Promise<ExpenseCategoryWithAccount[]> {
  await ensureCoreExpenseCategories();
  return db
    .select({
      id: expenseCategories.id,
      name: expenseCategories.name,
      chartAccountId: expenseCategories.chartAccountId,
      chartAccountCode: chartAccounts.code,
      chartAccountName: chartAccounts.name,
    })
    .from(expenseCategories)
    .leftJoin(chartAccounts, eq(expenseCategories.chartAccountId, chartAccounts.id))
    .orderBy(asc(expenseCategories.name));
}

/**
 * Returns a single expense category by primary key, or null if not found.
 */
export async function getExpenseCategoryById(id: string): Promise<ExpenseCategory | null> {
  const result = await db.select().from(expenseCategories).where(eq(expenseCategories.id, id));

  return result[0] ?? null;
}

export type MonthlyExpenseSummary = {
  month: string;
  count: number;
  categorizedCount?: number;
  uncategorizedCount?: number;
  totalExpenses: number;
  totalCategorized: number;
  totalUncategorized: number;
};

/**
 * Returns a monthly summary of expenses for a given financial year.
 * Aggregates count, total spent, categorized, and uncategorized sums.
 */
export async function getExpenseMonthlySummaries(
  year: number,
  divisionId?: string,
  category?: string,
): Promise<MonthlyExpenseSummary[]> {
  const conditions = [
    sql`${expenses.date} >= ${`${year}-03-01`}`,
    sql`${expenses.date} < ${`${year + 1}-03-01`}`,
  ];

  if (divisionId) conditions.push(eq(expenses.divisionId, divisionId));
  if (category) conditions.push(eq(expenses.category, category));

  const result = await db
    .select({
      month: sql<string>`TO_CHAR(${expenses.date}, 'YYYY-MM')`,
      count: sql<number>`count(*)::int`,
      categorizedCount: sql<number>`count(CASE WHEN ${expenses.category} != 'Uncategorized' THEN 1 END)::int`,
      uncategorizedCount: sql<number>`count(CASE WHEN ${expenses.category} = 'Uncategorized' THEN 1 END)::int`,
      totalExpenses: sql<number>`COALESCE(SUM(${expenses.amount}), 0)::numeric`,
      totalCategorized: sql<number>`COALESCE(SUM(CASE WHEN ${expenses.category} != 'Uncategorized' THEN ${expenses.amount} ELSE 0 END), 0)::numeric`,
      totalUncategorized: sql<number>`COALESCE(SUM(CASE WHEN ${expenses.category} = 'Uncategorized' THEN ${expenses.amount} ELSE 0 END), 0)::numeric`,
    })
    .from(expenses)
    .where(and(...conditions))
    .groupBy(sql`TO_CHAR(${expenses.date}, 'YYYY-MM')`)
    .orderBy(desc(sql`TO_CHAR(${expenses.date}, 'YYYY-MM')`));

  return result.map((r) => ({
    month: r.month,
    count: r.count,
    categorizedCount: Number(r.categorizedCount),
    uncategorizedCount: Number(r.uncategorizedCount),
    totalExpenses: Number(r.totalExpenses),
    totalCategorized: Number(r.totalCategorized),
    totalUncategorized: Number(r.totalUncategorized),
  }));
}

export type ExpenseDraftRow = {
  id: string;
  status: string;
  date: string;
  divisionId: string | null;
  divisionName: string | null;
  category: string | null;
  description: string | null;
  amount: string | null;
  receiptUrl: string | null;
  receiptFileName: string | null;
  receiptFileSize: string | null;
  submittedAt: Date;
  reviewedBy: string | null;
  reviewedAt: Date | null;
  approvedExpenseId: string | null;
};

/**
 * Returns all pending expense drafts submitted via Quick Receipt Snap,
 * ordered newest first.
 */
export async function getPendingExpenseDrafts(): Promise<ExpenseDraftRow[]> {
  return db
    .select({
      id: expenseDrafts.id,
      status: expenseDrafts.status,
      date: sql<string>`${expenseDrafts.date}::text`,
      divisionId: expenseDrafts.divisionId,
      divisionName: divisions.name,
      category: expenseDrafts.category,
      description: expenseDrafts.description,
      amount: expenseDrafts.amount,
      receiptUrl: expenseDrafts.receiptUrl,
      receiptFileName: expenseDrafts.receiptFileName,
      receiptFileSize: expenseDrafts.receiptFileSize,
      submittedAt: expenseDrafts.submittedAt,
      reviewedBy: expenseDrafts.reviewedBy,
      reviewedAt: expenseDrafts.reviewedAt,
      approvedExpenseId: expenseDrafts.approvedExpenseId,
    })
    .from(expenseDrafts)
    .leftJoin(divisions, eq(expenseDrafts.divisionId, divisions.id))
    .where(eq(expenseDrafts.status, 'pending'))
    .orderBy(desc(expenseDrafts.submittedAt));
}

/**
 * Returns a single expense draft by id, or null if not found.
 */
export async function getExpenseDraftById(id: string): Promise<ExpenseDraftRow | null> {
  const result = await db
    .select({
      id: expenseDrafts.id,
      status: expenseDrafts.status,
      date: sql<string>`${expenseDrafts.date}::text`,
      divisionId: expenseDrafts.divisionId,
      divisionName: divisions.name,
      category: expenseDrafts.category,
      description: expenseDrafts.description,
      amount: expenseDrafts.amount,
      receiptUrl: expenseDrafts.receiptUrl,
      receiptFileName: expenseDrafts.receiptFileName,
      receiptFileSize: expenseDrafts.receiptFileSize,
      submittedAt: expenseDrafts.submittedAt,
      reviewedBy: expenseDrafts.reviewedBy,
      reviewedAt: expenseDrafts.reviewedAt,
      approvedExpenseId: expenseDrafts.approvedExpenseId,
    })
    .from(expenseDrafts)
    .leftJoin(divisions, eq(expenseDrafts.divisionId, divisions.id))
    .where(eq(expenseDrafts.id, id));

  return result[0] ?? null;
}
