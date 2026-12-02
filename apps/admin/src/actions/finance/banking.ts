'use server';

import { z } from 'zod';
import { revalidatePath } from 'next/cache';
import {
  getTrialBalance,
  upsertBankReconciliation,
  type BankAccountCode,
  type BankReconciliationAllocationLine,
} from '@pmg/db';
import { getSessionOrRedirect } from '@/lib/auth';
import { hasSessionRole } from '@/lib/roles';
import {
  postBankReconciliationAdjustment,
  postBankReconciliationAllocations,
  postFy2027OpeningBalanceTrueUp,
  postOwnerWithdrawalJournalEntry,
  postQuickBankEntry,
  type BankReconciliationContraCode,
  type OwnerWithdrawalMode,
} from '@/lib/accounting/posting';

function revalidateBankingPaths() {
  revalidatePath('/finance/banking');
  revalidatePath('/finance/expenses');
  revalidatePath('/finance');
  revalidatePath('/accounting');
  revalidatePath('/accounting/trial-balance');
  revalidatePath('/accounting/general-ledger');
  revalidatePath('/accounting/journals');
  revalidatePath('/accounting/profit-and-loss');
  revalidatePath('/dashboard');
}

const ReconcileSchema = z.object({
  period: z.string().regex(/^\d{4}-\d{2}$/, 'Period must be YYYY-MM'),
  accountCode: z.enum(['1010', '1020', '1030']),
  statementDate: z.string().min(10, 'Statement date is required'),
  statementBalance: z.coerce.number(),
  postAdjustment: z.boolean().optional().default(false),
  contraCode: z.enum(['5110', '4030', '1250', '3010']).optional(),
  notes: z.string().max(500).optional(),
});

export async function reconcileBankAccount(
  input: z.input<typeof ReconcileSchema>,
): Promise<{ error?: string; status?: 'reconciled' | 'variance'; variance?: number }> {
  const session = await getSessionOrRedirect();
  if (!hasSessionRole(session, 'admin')) {
    return { error: 'Unauthorized: Admin role required.' };
  }

  try {
    const parsed = ReconcileSchema.safeParse(input);
    if (!parsed.success) {
      return { error: parsed.error.issues[0]?.message ?? 'Invalid reconciliation input.' };
    }
    const d = parsed.data;

    // Live book balance as of statementDate
    const tb = await getTrialBalance(undefined, undefined, undefined, d.statementDate);
    const bookBalance = tb.find((r) => r.accountCode === d.accountCode)?.balance ?? 0;
    const rawVariance = Number((d.statementBalance - bookBalance).toFixed(2));

    let adjustmentJournalId: string | null = null;
    let finalBookBalance = bookBalance;
    let finalVariance = rawVariance;
    let finalStatus: 'reconciled' | 'variance' =
      Math.abs(rawVariance) < 0.01 ? 'reconciled' : 'variance';

    if (Math.abs(rawVariance) >= 0.01 && d.postAdjustment) {
      if (!d.contraCode) {
        return { error: 'Please choose a contra account for the balancing journal entry.' };
      }

      const adj = await postBankReconciliationAdjustment({
        accountCode: d.accountCode as BankAccountCode,
        date: d.statementDate,
        delta: rawVariance,
        contraCode: d.contraCode as BankReconciliationContraCode,
        description:
          d.notes?.trim() || `Bank reconciliation adjustment (${d.accountCode} · ${d.period})`,
        createdBy: session.user.id,
      });

      if (adj.error) return { error: adj.error };
      adjustmentJournalId = adj.entryId ?? null;
      finalBookBalance = d.statementBalance;
      finalVariance = 0;
      finalStatus = 'reconciled';
    }

    await upsertBankReconciliation({
      period: d.period,
      accountCode: d.accountCode as BankAccountCode,
      statementDate: d.statementDate,
      statementBalance: d.statementBalance,
      bookBalance: finalBookBalance,
      variance: finalVariance,
      adjustmentJournalId,
      status: finalStatus,
      notes: d.notes?.trim() || null,
      reconciledBy: session.user.id,
    });

    revalidateBankingPaths();
    return { status: finalStatus, variance: finalVariance };
  } catch (err) {
    return { error: err instanceof Error ? err.message : 'Failed to save reconciliation.' };
  }
}

const DraftAllocationLineSchema = z.object({
  id: z.string().min(1),
  accountCode: z.string().min(1, 'Account is required'),
  amount: z.coerce.number().nonnegative('Amount must be zero or greater'),
  direction: z.enum(['outflow', 'inflow']),
  description: z.string().max(300),
  expenseCategory: z.string().max(120).optional(),
});

const FinalAllocationLineSchema = DraftAllocationLineSchema.extend({
  amount: z.coerce.number().positive('Allocation amount must be greater than zero'),
  description: z
    .string()
    .trim()
    .min(1, 'Description is required for each allocation line')
    .max(300),
});

const SaveReconciliationDraftSchema = z.object({
  period: z.string().regex(/^\d{4}-\d{2}$/, 'Period must be YYYY-MM'),
  accountCode: z.enum(['1010', '1020', '1030']),
  statementDate: z.string().min(10, 'Statement date is required'),
  statementBalance: z.coerce.number(),
  allocations: z.array(DraftAllocationLineSchema).default([]),
  notes: z.string().max(500).optional(),
});

const FinalizeReconciliationSchema = z.object({
  period: z.string().regex(/^\d{4}-\d{2}$/, 'Period must be YYYY-MM'),
  accountCode: z.enum(['1010', '1020', '1030']),
  statementDate: z.string().min(10, 'Statement date is required'),
  statementBalance: z.coerce.number(),
  allocations: z.array(FinalAllocationLineSchema).default([]),
  notes: z.string().max(500).optional(),
});

export async function getBankBookBalanceForDate(
  accountCode: BankAccountCode,
  statementDate: string,
): Promise<{ error?: string; bookBalance?: number }> {
  const session = await getSessionOrRedirect();
  if (!hasSessionRole(session, 'admin')) {
    return { error: 'Unauthorized: Admin role required.' };
  }

  try {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(statementDate)) {
      return { error: 'Statement date must be YYYY-MM-DD.' };
    }
    const tb = await getTrialBalance(undefined, undefined, undefined, statementDate);
    const bookBalance = tb.find((r) => r.accountCode === accountCode)?.balance ?? 0;
    return { bookBalance: Number(bookBalance.toFixed(2)) };
  } catch (err) {
    return { error: err instanceof Error ? err.message : 'Failed to load book balance.' };
  }
}

export async function saveBankReconciliationDraft(
  input: z.input<typeof SaveReconciliationDraftSchema>,
): Promise<{
  error?: string;
  status?: 'variance';
  bookBalance?: number;
  variance?: number;
}> {
  const session = await getSessionOrRedirect();
  if (!hasSessionRole(session, 'admin')) {
    return { error: 'Unauthorized: Admin role required.' };
  }

  try {
    const parsed = SaveReconciliationDraftSchema.safeParse(input);
    if (!parsed.success) {
      return { error: parsed.error.issues[0]?.message ?? 'Invalid draft reconciliation input.' };
    }
    const d = parsed.data;
    const statementPeriod = d.statementDate.slice(0, 7);
    if (d.period !== statementPeriod) {
      return {
        error: `Reconciliation period (${d.period}) must match statement date period (${statementPeriod}).`,
      };
    }

    const statementCents = Math.round(d.statementBalance * 100);
    if (Math.abs(d.statementBalance * 100 - statementCents) > 1e-6) {
      return { error: 'Statement balance must have at most 2 decimal places.' };
    }
    const normalizedStatementBalance = statementCents / 100;

    for (const line of d.allocations) {
      if (line.accountCode === d.accountCode) {
        return { error: `Cannot allocate ${d.accountCode} against itself.` };
      }
      const lineCents = Math.round(line.amount * 100);
      if (Math.abs(line.amount * 100 - lineCents) > 1e-6) {
        return { error: 'Allocation amounts must have at most 2 decimal places.' };
      }
    }

    const tb = await getTrialBalance(undefined, undefined, undefined, d.statementDate);
    const bookBalance = tb.find((r) => r.accountCode === d.accountCode)?.balance ?? 0;
    const bookCents = Math.round(bookBalance * 100);
    const normalizedBookBalance = bookCents / 100;
    const rawVariance = Number(((statementCents - bookCents) / 100).toFixed(2));

    const allocations: BankReconciliationAllocationLine[] = d.allocations.map((line) => ({
      id: line.id,
      accountCode: line.accountCode,
      amount: Math.round(line.amount * 100) / 100,
      direction: line.direction,
      description: line.description.trim(),
      ...(line.expenseCategory?.trim() ? { expenseCategory: line.expenseCategory.trim() } : {}),
    }));

    await upsertBankReconciliation({
      period: d.period,
      accountCode: d.accountCode as BankAccountCode,
      statementDate: d.statementDate,
      statementBalance: normalizedStatementBalance,
      bookBalance: normalizedBookBalance,
      variance: rawVariance,
      adjustmentJournalId: null,
      status: 'variance',
      draftAllocations: allocations,
      notes: d.notes?.trim() || null,
      reconciledBy: session.user.id,
      rejectIfReconciled: true,
    });

    revalidateBankingPaths();
    return {
      status: 'variance',
      bookBalance: Number(bookBalance.toFixed(2)),
      variance: rawVariance,
    };
  } catch (err) {
    return { error: err instanceof Error ? err.message : 'Failed to save reconciliation draft.' };
  }
}

export async function finalizeBankReconciliation(
  input: z.input<typeof FinalizeReconciliationSchema>,
): Promise<{
  error?: string;
  status?: 'reconciled';
  entryCount?: number;
}> {
  const session = await getSessionOrRedirect();
  if (!hasSessionRole(session, 'admin')) {
    return { error: 'Unauthorized: Admin role required.' };
  }

  try {
    const parsed = FinalizeReconciliationSchema.safeParse(input);
    if (!parsed.success) {
      return { error: parsed.error.issues[0]?.message ?? 'Invalid reconciliation input.' };
    }
    const d = parsed.data;

    const res = await postBankReconciliationAllocations({
      accountCode: d.accountCode as BankAccountCode,
      period: d.period,
      statementDate: d.statementDate,
      statementBalance: d.statementBalance,
      allocations: d.allocations,
      notes: d.notes?.trim() || null,
      createdBy: session.user.id,
    });

    if (res.error) return { error: res.error };

    revalidateBankingPaths();
    return {
      status: 'reconciled',
      entryCount: res.entryCount ?? 0,
    };
  } catch (err) {
    return { error: err instanceof Error ? err.message : 'Failed to finalize reconciliation.' };
  }
}

const OwnerWithdrawalSchema = z.object({
  date: z.string().min(10, 'Date is required'),
  amount: z.coerce.number().positive('Amount must be greater than zero'),
  mode: z.enum(['director_loan', 'loan_repayment', 'salary_advance']),
  accountCode: z.enum(['1010', '1020', '1030']).default('1010'),
  description: z.string().max(300).optional(),
});

export async function recordOwnerWithdrawal(
  input: z.input<typeof OwnerWithdrawalSchema>,
): Promise<{ error?: string; entryId?: string }> {
  const session = await getSessionOrRedirect();
  if (!hasSessionRole(session, 'admin')) {
    return { error: 'Unauthorized: Admin role required.' };
  }

  try {
    const parsed = OwnerWithdrawalSchema.safeParse(input);
    if (!parsed.success) {
      return { error: parsed.error.issues[0]?.message ?? 'Invalid input.' };
    }
    const d = parsed.data;

    // Prevent accidental overdraft on cash withdrawals (director_loan or salary_advance)
    if (d.mode !== 'loan_repayment') {
      const tb = await getTrialBalance();
      const avail = tb.find((r) => r.accountCode === d.accountCode)?.balance ?? 0;
      if (d.amount > avail + 0.005) {
        return {
          error: `Insufficient funds in ${d.accountCode}: available ${avail.toFixed(2)}, requested ${d.amount.toFixed(2)}. Transfer cash or choose another bank account.`,
        };
      }
    }

    const res = await postOwnerWithdrawalJournalEntry({
      date: d.date,
      amount: d.amount,
      mode: d.mode as OwnerWithdrawalMode,
      accountCode: d.accountCode as BankAccountCode,
      description: d.description?.trim() || '',
      createdBy: session.user.id,
    });

    if (res.error) return { error: res.error };

    revalidateBankingPaths();
    return { entryId: res.entryId };
  } catch (err) {
    return { error: err instanceof Error ? err.message : 'Failed to record entry.' };
  }
}

const QuickBankEntrySchema = z.object({
  type: z.enum(['bank_fee', 'interest']),
  accountCode: z.enum(['1010', '1020', '1030']).default('1010'),
  date: z.string().min(10, 'Date is required'),
  amount: z.coerce.number().positive('Amount must be greater than zero'),
  description: z.string().max(300).optional(),
});

export async function recordQuickBankEntry(
  input: z.input<typeof QuickBankEntrySchema>,
): Promise<{ error?: string; entryId?: string }> {
  const session = await getSessionOrRedirect();
  if (!hasSessionRole(session, 'admin')) {
    return { error: 'Unauthorized: Admin role required.' };
  }

  try {
    const parsed = QuickBankEntrySchema.safeParse(input);
    if (!parsed.success) {
      return { error: parsed.error.issues[0]?.message ?? 'Invalid input.' };
    }
    const d = parsed.data;

    if (d.type === 'bank_fee') {
      const tb = await getTrialBalance();
      const avail = tb.find((r) => r.accountCode === d.accountCode)?.balance ?? 0;
      if (d.amount > avail + 0.005) {
        return {
          error: `Insufficient funds in ${d.accountCode}: available ${avail.toFixed(2)}, bank fee ${d.amount.toFixed(2)}.`,
        };
      }
    }

    const res = await postQuickBankEntry({
      type: d.type,
      accountCode: d.accountCode as BankAccountCode,
      date: d.date,
      amount: d.amount,
      description: d.description?.trim() || '',
      createdBy: session.user.id,
    });

    if (res.error) return { error: res.error };

    revalidateBankingPaths();
    return { entryId: res.entryId };
  } catch (err) {
    return { error: err instanceof Error ? err.message : 'Failed to record bank entry.' };
  }
}

const Fy2027TransitionSchema = z.object({
  realChequeBalance: z.coerce.number(),
  realSavingsBalance: z.coerce.number(),
});

export async function runFy2027TransitionWizard(
  input: z.input<typeof Fy2027TransitionSchema>,
): Promise<{ error?: string; postedEntries?: number }> {
  const session = await getSessionOrRedirect();
  if (!hasSessionRole(session, 'admin')) {
    return { error: 'Unauthorized: Admin role required.' };
  }

  try {
    const parsed = Fy2027TransitionSchema.safeParse(input);
    if (!parsed.success) {
      return { error: parsed.error.issues[0]?.message ?? 'Invalid balances.' };
    }

    const res = await postFy2027OpeningBalanceTrueUp({
      realChequeBalance: parsed.data.realChequeBalance,
      realSavingsBalance: parsed.data.realSavingsBalance,
      createdBy: session.user.id,
    });

    if (res.error) return { error: res.error };

    revalidateBankingPaths();
    return { postedEntries: res.postedEntries };
  } catch (err) {
    return { error: err instanceof Error ? err.message : 'Failed to run FY2027 transition.' };
  }
}
