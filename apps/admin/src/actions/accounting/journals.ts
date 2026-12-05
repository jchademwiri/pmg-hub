'use server';

import { z } from 'zod';
import { revalidatePath } from 'next/cache';
import {
  getDb,
  chartAccounts,
  dividendPayouts,
  expenses,
  journalEntries,
  journalLines,
  accountingPeriods,
  eq,
  and,
  sql,
  desc,
  getNextAccountCode,
  validateJournalLines,
  getNextJournalEntryNumber,
  isPeriodOpen,
  ensureOpenPeriod,
  lockPeriod,
  reopenPeriod,
  deleteSnapshot,
  getTrialBalance,
  inArray,
} from '@pmg/db';
import { getSessionOrRedirect } from '@/lib/auth';
import { hasSessionRole } from '@/lib/roles';
import { performMonthClose } from '@/lib/accounting/close-month';
import { authorizePeriodReopen } from '@/lib/accounting/reopen-guard';

// ── Chart of Accounts ─────────────────────────────────────────────────────────

const AccountTypeEnum = z.enum(['asset', 'liability', 'equity', 'revenue', 'expense']);

const CreateAccountSchema = z.object({
  name: z.string().min(1).max(200),
  type: AccountTypeEnum,
  code: z.string().max(20).optional(),
  description: z.string().max(500).optional().nullable(),
  parentId: z.string().uuid().optional().nullable(),
  isPostingAccount: z.coerce.boolean().default(true),
});

export async function createChartAccount(
  formData: FormData,
): Promise<{ error?: string; accountId?: string }> {
  const session = await getSessionOrRedirect();
  if (!hasSessionRole(session, 'admin')) {
    return { error: 'Unauthorized: Admin role required.' };
  }

  try {
    const raw = {
      name: formData.get('name') as string,
      type: formData.get('type') as string,
      code: (formData.get('code') as string) || undefined,
      description: (formData.get('description') as string) || undefined,
      parentId: (formData.get('parentId') as string) || undefined,
      isPostingAccount: formData.get('isPostingAccount') !== 'off',
    };

    const parsed = CreateAccountSchema.safeParse(raw);
    if (!parsed.success) {
      return { error: parsed.error.issues[0]?.message ?? 'Validation error' };
    }

    const db = getDb();
    const code = parsed.data.code || (await getNextAccountCode(parsed.data.type));

    // Check code uniqueness
    const [existing] = await db
      .select({ id: chartAccounts.id })
      .from(chartAccounts)
      .where(eq(chartAccounts.code, code))
      .limit(1);

    if (existing) {
      return { error: `Account code "${code}" already exists.` };
    }

    const [inserted] = await db
      .insert(chartAccounts)
      .values({
        code,
        name: parsed.data.name,
        type: parsed.data.type,
        description: parsed.data.description ?? null,
        parentId: parsed.data.parentId ?? null,
        isPostingAccount: parsed.data.isPostingAccount,
      })
      .returning({ id: chartAccounts.id });

    revalidatePath('/accounting/chart-of-accounts');
    return { accountId: inserted?.id };
  } catch (err) {
    console.error('Failed to create chart account:', err);
    return { error: 'Failed to create account. Please try again.' };
  }
}

const UpdateAccountSchema = z.object({
  id: z.string().uuid(),
  name: z.string().min(1).max(200).optional(),
  description: z.string().max(500).optional().nullable(),
  isActive: z.coerce.boolean().optional(),
  isPostingAccount: z.coerce.boolean().optional(),
});

export async function updateChartAccount(
  id: string,
  formData: FormData,
): Promise<{ error?: string }> {
  const session = await getSessionOrRedirect();
  if (!hasSessionRole(session, 'admin')) {
    return { error: 'Unauthorized: Admin role required.' };
  }

  try {
    const raw = {
      name: (formData.get('name') as string) || undefined,
      description: (formData.get('description') as string) || undefined,
      isActive: formData.has('isActive') ? formData.get('isActive') === 'on' : undefined,
      isPostingAccount: formData.has('isPostingAccount')
        ? formData.get('isPostingAccount') === 'on'
        : undefined,
    };

    const parsed = UpdateAccountSchema.safeParse({ ...raw, id });
    if (!parsed.success) {
      return { error: parsed.error.issues[0]?.message ?? 'Validation error' };
    }

    const db = getDb();
    const { id: accountId, ...rawUpdates } = parsed.data;
    const updates = Object.fromEntries(
      Object.entries(rawUpdates).filter(([, value]) => value !== undefined),
    );

    await db
      .update(chartAccounts)
      .set({ ...updates, updatedAt: new Date() })
      .where(eq(chartAccounts.id, accountId));

    revalidatePath('/accounting/chart-of-accounts');
    return {};
  } catch (err) {
    console.error('Failed to update chart account:', err);
    return { error: 'Failed to update account. Please try again.' };
  }
}

// ── Journal Entry Validation ──────────────────────────────────────────────────

const CreateJournalLineSchema = z.object({
  accountId: z.string().uuid(),
  debit: z.coerce.number().min(0).optional().nullable(),
  credit: z.coerce.number().min(0).optional().nullable(),
  description: z.string().max(500).optional().nullable(),
});

const CreateJournalEntrySchema = z.object({
  divisionId: z.string().uuid(),
  entryDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  description: z.string().min(1).max(500),
  lines: z.array(CreateJournalLineSchema).min(2),
});

/**
 * Creates a journal entry with balanced debit/credit lines.
 * Returns an error if the entry does not balance.
 */
export async function createJournalEntry(data: {
  divisionId: string;
  entryDate: string;
  description: string;
  lines: { accountId: string; debit?: number; credit?: number; description?: string }[];
}): Promise<{ error?: string; entryId?: string }> {
  const session = await getSessionOrRedirect();
  if (!hasSessionRole(session, 'admin')) {
    return { error: 'Unauthorized: Admin role required.' };
  }

  try {
    const parsed = CreateJournalEntrySchema.safeParse(data);
    if (!parsed.success) {
      return { error: parsed.error.issues[0]?.message ?? 'Validation error' };
    }

    // Validate lines balance
    const validation = validateJournalLines(parsed.data.lines);
    if (!validation.valid) {
      return { error: validation.error };
    }

    // Check period is open
    const period = parsed.data.entryDate.slice(0, 7); // YYYY-MM
    if (!(await isPeriodOpen(period))) {
      return {
        error: `Period ${period} is closed. Cannot create journal entries in a closed period.`,
      };
    }

    // Auto-create period record if it doesn't exist
    await ensureOpenPeriod(period);

    const db = getDb();

    // Create the entry and its lines atomically in a transaction
    const entry = await db.transaction(async (tx) => {
      const entryNumber = await getNextJournalEntryNumber(tx, parsed.data.entryDate);
      const [e] = await tx
        .insert(journalEntries)
        .values({
          entryNumber,
          entryDate: parsed.data.entryDate,
          period,
          divisionId: parsed.data.divisionId,
          description: parsed.data.description,
          status: 'draft',
          createdBy: session.user.id,
        })
        .returning({ id: journalEntries.id });

      if (!e) throw new Error('Failed to create journal entry.');

      if (parsed.data.lines.length > 0) {
        await tx.insert(journalLines).values(
          parsed.data.lines.map((line) => ({
            journalEntryId: e.id,
            accountId: line.accountId,
            debit: line.debit ? String(line.debit) : null,
            credit: line.credit ? String(line.credit) : null,
            description: line.description ?? null,
          })),
        );
      }

      return e;
    });

    revalidatePath('/accounting/journals');
    revalidatePath('/accounting/chart-of-accounts');
    return { entryId: entry.id };
  } catch (err) {
    console.error('Failed to create journal entry:', err);
    return { error: 'Failed to create journal entry. Please try again.' };
  }
}

// ── Journal Entry Posting ─────────────────────────────────────────────────────

/**
 * Posts a draft journal entry (changes status from draft to posted).
 */
export async function postJournalEntry(id: string): Promise<{ error?: string }> {
  const session = await getSessionOrRedirect();
  if (!hasSessionRole(session, 'admin')) {
    return { error: 'Unauthorized: Admin role required.' };
  }

  try {
    const db = getDb();

    const outcome = await db.transaction(async (tx) => {
      const [entry] = await tx
        .select()
        .from(journalEntries)
        .where(eq(journalEntries.id, id))
        .for('update');

      if (!entry) return { error: 'Journal entry not found.' };
      if (entry.status !== 'draft') return { error: 'Only draft entries can be posted.' };

      const lines = await tx.select().from(journalLines).where(eq(journalLines.journalEntryId, id));

      const validation = validateJournalLines(lines);
      if (!validation.valid) return { error: validation.error };

      if (!(await isPeriodOpen(entry.period))) {
        return { error: `Period ${entry.period} is closed.` };
      }

      await tx
        .update(journalEntries)
        .set({
          status: 'posted',
          postedAt: new Date(),
          postedBy: session.user.id,
          updatedAt: new Date(),
        })
        .where(eq(journalEntries.id, id));

      return {};
    });

    if (outcome.error) return outcome;

    revalidatePath('/accounting/journals');
    revalidatePath('/accounting/trial-balance');
    revalidatePath('/accounting/general-ledger');
    revalidatePath('/accounting/profit-and-loss');
    return {};
  } catch (err) {
    console.error('Failed to post journal entry:', err);
    return { error: 'Failed to post journal entry.' };
  }
}

/**
 * Voids a journal entry (posted or draft).
 */
export async function voidJournalEntry(id: string, reason: string): Promise<{ error?: string }> {
  const session = await getSessionOrRedirect();
  if (!hasSessionRole(session, 'admin')) {
    return { error: 'Unauthorized: Admin role required.' };
  }

  try {
    const db = getDb();

    const outcome = await db.transaction(async (tx) => {
      const [entry] = await tx
        .select()
        .from(journalEntries)
        .where(eq(journalEntries.id, id))
        .for('update');

      if (!entry) return { error: 'Journal entry not found.' };
      if (entry.status === 'void') return { error: 'Entry is already voided.' };

      if (!(await isPeriodOpen(entry.period))) {
        return {
          error: `Period ${entry.period} is closed or locked and entries cannot be voided.`,
        };
      }

      await tx
        .update(journalEntries)
        .set({
          status: 'void',
          voidedAt: new Date(),
          voidedBy: session.user.id,
          voidReason: reason || null,
          updatedAt: new Date(),
        })
        .where(eq(journalEntries.id, id));

      // Keep sub-ledgers in sync when a banking/governance/expenses-originated journal entry is voided:
      if (entry.sourceTable === 'expenses' && entry.sourceId) {
        await tx.delete(expenses).where(eq(expenses.id, entry.sourceId));
      }

      if (entry.sourceModule === 'governance') {
        await tx.delete(dividendPayouts).where(eq(dividendPayouts.journalEntryId, id));
      }

      return { status: entry.status };
    });

    if ('error' in outcome && outcome.error) return { error: outcome.error };

    revalidatePath('/accounting');
    revalidatePath('/accounting/journals');
    revalidatePath('/finance');
    revalidatePath('/finance/banking');
    revalidatePath('/finance/expenses');
    revalidatePath('/finance/projections');
    if (outcome.status === 'posted') {
      revalidatePath('/accounting/trial-balance');
      revalidatePath('/accounting/general-ledger');
      revalidatePath('/accounting/profit-and-loss');
    }
    return {};
  } catch (err) {
    console.error('Failed to void journal entry:', err);
    return { error: 'Failed to void journal entry.' };
  }
}

// ── Accounting Periods ────────────────────────────────────────────────────────

/**
 * Closes an accounting period.
 *
 * Shares `performMonthClose()` with `closeMonth()` so both close paths apply the
 * same guards and both write the monthly snapshot the dashboard replays.
 */
export async function closeAccountingPeriod(period: string): Promise<{ error?: string }> {
  const session = await getSessionOrRedirect();
  if (!hasSessionRole(session, 'admin')) {
    return { error: 'Unauthorized: Admin role required.' };
  }

  const result = await performMonthClose(period, session.user.id);
  if (result.error) {
    return result;
  }

  revalidatePath('/accounting/periods');
  revalidatePath('/accounting/journals');
  revalidatePath('/dashboard');
  revalidatePath('/insights/snapshots');
  return {};
}

/**
 * Locks an accounting period permanently.
 */
export async function lockAccountingPeriod(period: string): Promise<{ error?: string }> {
  const session = await getSessionOrRedirect();
  if (!hasSessionRole(session, 'admin')) {
    return { error: 'Unauthorized: Admin role required.' };
  }

  try {
    await lockPeriod(period, session.user.id);
    revalidatePath('/accounting/periods');
    revalidatePath('/accounting/journals');
    return {};
  } catch (err) {
    console.error('Failed to lock period:', err);
    return { error: 'Failed to lock period.' };
  }
}

/**
 * Reopens a closed accounting period.
 *
 * Uses the same governance as `reopenMonth()`: admin password (timing-safe),
 * a shared rate-limit budget, and snapshot cleanup so the dashboard cannot be
 * left showing the month as closed. Periods closed from this page never create
 * a snapshot, so its absence is not an error — only a present one is deleted.
 */
export async function reopenAccountingPeriod(
  period: string,
  adminPassword: string,
): Promise<{ error?: string }> {
  const session = await getSessionOrRedirect();
  if (!hasSessionRole(session, 'admin')) {
    return { error: 'Unauthorized: Admin role required.' };
  }

  const auth = await authorizePeriodReopen(session.user.id, period, adminPassword);
  if (auth.error) {
    return { error: auth.error };
  }

  try {
    await reopenPeriod(period);
    await deleteSnapshot(period);
    revalidatePath('/accounting/periods');
    revalidatePath('/accounting/journals');
    revalidatePath('/dashboard');
    revalidatePath('/insights/snapshots');
    return {};
  } catch (err) {
    console.error('Failed to reopen period:', err);
    return {
      error:
        err instanceof Error && err.message.includes('permanently locked')
          ? err.message
          : 'Failed to reopen period.',
    };
  }
}

export async function fetchJournalsByMonth(year: number, month: number, status?: string) {
  await getSessionOrRedirect();
  const { getJournalEntries } = await import('@pmg/db');
  const period = `${year}-${month.toString().padStart(2, '0')}`;
  const journalsResult = await getJournalEntries({ period, status, page: 1, pageSize: 5000 });
  return { data: journalsResult.data };
}

export async function fetchJournalsByYear(year: number, status?: string) {
  await getSessionOrRedirect();
  const { getJournalEntries } = await import('@pmg/db');
  const journalsResult = await getJournalEntries({ year, status, page: 1, pageSize: 5000 });
  return { data: journalsResult.data };
}

function getStartAndEndOfMonth(year: number, month: number) {
  const startDate = `${year}-${month.toString().padStart(2, '0')}-01`;
  const endOfMonth = new Date(year, month, 0).getDate();
  const endDate = `${year}-${month.toString().padStart(2, '0')}-${endOfMonth}`;
  return { startDate, endDate };
}

function getStartAndEndOfFinancialYear(year: number) {
  // Financial year: March 1 of year to Feb 28/29 of year+1
  const startDate = `${year}-03-01`;
  const endOfMonth = new Date(year + 1, 2, 0).getDate();
  const endDate = `${year + 1}-02-${endOfMonth}`;
  return { startDate, endDate };
}

export async function fetchGeneralLedgerByMonth(year: number, month: number, accountId?: string) {
  await getSessionOrRedirect();
  const { getGeneralLedger } = await import('@pmg/db');
  const { startDate, endDate } = getStartAndEndOfMonth(year, month);
  const result = await getGeneralLedger({ startDate, endDate, accountId, page: 1, pageSize: 5000 });
  return { data: result.data };
}

export async function fetchGeneralLedgerByYear(year: number, accountId?: string) {
  await getSessionOrRedirect();
  const { getGeneralLedger } = await import('@pmg/db');
  const { startDate, endDate } = getStartAndEndOfFinancialYear(year);
  const result = await getGeneralLedger({ startDate, endDate, accountId, page: 1, pageSize: 5000 });
  return { data: result.data };
}

/**
 * Records a physical cash transfer between two liquid bank/savings accounts.
 * E.g., Transferring PMG Share cash from Cheque (1010) to Savings (1020).
 *
 * Dr Destination Account (toAccountId) = amount
 * Cr Source Account (fromAccountId)      = amount
 */
export async function recordCashTransfer(data: {
  fromAccountId: string;
  toAccountId: string;
  amount: number;
  date: string;
  description: string;
}): Promise<{ error?: string; entryId?: string }> {
  const session = await getSessionOrRedirect();
  if (!hasSessionRole(session, 'admin')) {
    return { error: 'Unauthorized: Admin role required.' };
  }

  try {
    const { fromAccountId, toAccountId, amount, date, description } = data;

    if (amount <= 0) return { error: 'Transfer amount must be positive.' };
    if (!fromAccountId || !toAccountId || fromAccountId === toAccountId)
      return { error: 'Source and destination accounts must be different.' };

    const period = date.slice(0, 7);
    if (!(await isPeriodOpen(period))) {
      return { error: `Period ${period} is closed.` };
    }
    await ensureOpenPeriod(period);

    const db = getDb();

    // Only allow transfers between liquid bank accounts (1010 / 1020 / 1030)
    const LIQUID_CODES = ['1010', '1020', '1030'];
    const transferAccounts = await db
      .select({ id: chartAccounts.id, code: chartAccounts.code })
      .from(chartAccounts)
      .where(inArray(chartAccounts.id, [fromAccountId, toAccountId]));
    const fromAcc = transferAccounts.find((a) => a.id === fromAccountId);
    const toAcc = transferAccounts.find((a) => a.id === toAccountId);
    if (
      !fromAcc ||
      !toAcc ||
      !LIQUID_CODES.includes(fromAcc.code) ||
      !LIQUID_CODES.includes(toAcc.code)
    ) {
      return { error: 'Transfers are only allowed between bank accounts (1010, 1020, 1030).' };
    }
    if (fromAcc.code === toAcc.code) {
      return { error: 'Source and destination accounts must be different.' };
    }

    // Prevent overdrawing the source account
    const tb = await getTrialBalance();
    const available = tb.find((r) => r.accountCode === fromAcc.code)?.balance ?? 0;
    if (amount > available + 0.005) {
      return {
        error: `Insufficient funds in ${fromAcc.code}: available R${available.toFixed(2)}, transfer R${amount.toFixed(2)}.`,
      };
    }

    // Default to first active division
    const [division] = await db.select({ id: chartAccounts.id }).from(chartAccounts).limit(1);

    // Fetch division from journalEntries if needed, or query divisions table
    const divisionRows = await db.execute(sql`SELECT id FROM divisions LIMIT 1`);
    const divisionId = (divisionRows.rows[0] as { id: string })?.id;

    if (!divisionId) return { error: 'No active division found.' };

    const entry = await db.transaction(async (tx) => {
      const entryNumber = await getNextJournalEntryNumber(tx, date);
      const [e] = await tx
        .insert(journalEntries)
        .values({
          entryNumber,
          entryDate: date,
          period,
          divisionId,
          description: description || 'Cash transfer',
          status: 'posted',
          sourceModule: 'accounting',
          sourceTable: 'cash_transfers',
          postedAt: new Date(),
          postedBy: session.user.id,
          createdBy: session.user.id,
        })
        .returning({ id: journalEntries.id });

      if (!e) throw new Error('Failed to create transfer entry.');

      await tx.insert(journalLines).values([
        {
          journalEntryId: e.id,
          accountId: toAccountId,
          debit: String(amount),
          credit: null,
          description: `Transfer in – ${description}`,
        },
        {
          journalEntryId: e.id,
          accountId: fromAccountId,
          debit: null,
          credit: String(amount),
          description: `Transfer out – ${description}`,
        },
      ]);

      return e;
    });

    revalidatePath('/accounting/journals');
    revalidatePath('/accounting/general-ledger');
    revalidatePath('/accounting/trial-balance');
    revalidatePath('/finance');
    revalidatePath('/finance/banking');
    return { entryId: entry.id };
  } catch (err) {
    console.error('Failed to record cash transfer:', err);
    return { error: 'Failed to record cash transfer.' };
  }
}

export async function postUnpostedExpensesCatchUpAction(): Promise<{
  error?: string;
  postedCount?: number;
  totalAmount?: number;
  period?: string;
}> {
  const session = await getSessionOrRedirect();
  if (!hasSessionRole(session, 'admin')) {
    return { error: 'Unauthorized: Admin role required.' };
  }

  try {
    const { postUnpostedExpensesCatchUp } = await import('@/lib/accounting/posting');
    const result = await postUnpostedExpensesCatchUp(session.user.id);
    if (result.error) return result;

    revalidatePath('/accounting');
    revalidatePath('/accounting/journals');
    revalidatePath('/accounting/trial-balance');
    revalidatePath('/accounting/general-ledger');
    revalidatePath('/accounting/profit-and-loss');
    revalidatePath('/finance/expenses');
    return result;
  } catch (err) {
    console.error('Failed to run unposted expenses catch-up:', err);
    return { error: 'Failed to post catch-up journal entries.' };
  }
}
