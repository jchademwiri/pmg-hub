'use server';

import { revalidatePath } from 'next/cache';
import { db, expenses, expenseDrafts, eq, and } from '@pmg/db';
import { getSessionOrRedirect } from '@/lib/auth';
import { getSASTToday } from '@/lib/format';
import { isPeriodClosed, getMinAllowedDate, getMinDateErrorMessage } from '@/lib/date-rules';
import { postExpenseJournalEntry } from '@/lib/accounting/posting';
import { uploadReceiptToR2 } from '@/lib/r2';
import { ExpenseSchema } from './schemas';

export async function approveExpenseDraft(
  draftId: string,
  formData: FormData,
): Promise<{ error?: string; expenseId?: string }> {
  try {
    const session = await getSessionOrRedirect();
    const raw = Object.fromEntries(formData);
    const result = ExpenseSchema.safeParse(raw);
    if (!result.success) {
      return { error: result.error.issues[0]?.message ?? 'Please fill in all required fields.' };
    }
    const parsed = result.data;

    const today = getSASTToday();
    if (parsed.date > today) {
      return { error: 'Expense date cannot be in the future.' };
    }
    if (await isPeriodClosed(parsed.date)) {
      const minDate = await getMinAllowedDate();
      return { error: getMinDateErrorMessage(minDate) };
    }

    const replacementFile = formData.get('receipt') as File | null;
    const uploadedReplacement = await uploadReceiptToR2(replacementFile);
    if (uploadedReplacement.error) {
      return { error: uploadedReplacement.error };
    }

    const reviewer = session.user.email || session.user.name || session.user.id;

    const expenseId = await db.transaction(async (tx) => {
      const [draft] = await tx
        .select()
        .from(expenseDrafts)
        .where(eq(expenseDrafts.id, draftId))
        .for('update');

      if (!draft) {
        throw new Error('DRAFT_NOT_FOUND');
      }
      if (draft.status !== 'pending') {
        throw new Error('DRAFT_ALREADY_REVIEWED');
      }

      const receiptUrl = uploadedReplacement.url ?? draft.receiptUrl ?? null;
      const receiptFileName = uploadedReplacement.fileName ?? draft.receiptFileName ?? null;
      const receiptFileSize = uploadedReplacement.fileSize
        ? String(uploadedReplacement.fileSize)
        : (draft.receiptFileSize ?? null);

      const [inserted] = await tx
        .insert(expenses)
        .values({
          date: parsed.date,
          divisionId: parsed.divisionId,
          clientId: parsed.clientId ?? null,
          category: parsed.category,
          description: parsed.description ?? null,
          amount: String(parsed.amount),
          receiptUrl,
          receiptFileName,
          receiptFileSize,
        })
        .returning({ id: expenses.id });

      if (!inserted) {
        throw new Error('Failed to insert expense record.');
      }

      const journalResult = await postExpenseJournalEntry({
        expenseId: inserted.id,
        amount: parsed.amount,
        date: parsed.date,
        category: parsed.category,
        description: parsed.description || undefined,
        divisionId: parsed.divisionId,
        tx,
      });
      if (journalResult.error) {
        throw new Error(journalResult.error);
      }

      await tx
        .update(expenseDrafts)
        .set({
          status: 'approved',
          date: parsed.date,
          divisionId: parsed.divisionId,
          category: parsed.category,
          description: parsed.description ?? null,
          amount: String(parsed.amount),
          receiptUrl,
          receiptFileName,
          receiptFileSize,
          reviewedBy: reviewer,
          reviewedAt: new Date(),
          approvedExpenseId: inserted.id,
        })
        .where(eq(expenseDrafts.id, draftId));

      return inserted.id;
    });

    revalidatePath('/finance/expenses');
    revalidatePath('/dashboard');
    revalidatePath('/accounting/journals');
    revalidatePath('/accounting/trial-balance');
    revalidatePath('/accounting/general-ledger');
    revalidatePath('/accounting/profit-and-loss');
    return { expenseId };
  } catch (err) {
    if (err instanceof Error) {
      if (err.message === 'DRAFT_NOT_FOUND') return { error: 'Pending receipt not found.' };
      if (err.message === 'DRAFT_ALREADY_REVIEWED') {
        return { error: 'This receipt has already been approved or discarded.' };
      }
    }
    return { error: 'Failed to approve and post expense. Please try again.' };
  }
}

export async function rejectExpenseDraft(draftId: string): Promise<{ error?: string }> {
  try {
    const session = await getSessionOrRedirect();
    const reviewer = session.user.email || session.user.name || session.user.id;

    const updated = await db
      .update(expenseDrafts)
      .set({
        status: 'rejected',
        reviewedBy: reviewer,
        reviewedAt: new Date(),
      })
      .where(and(eq(expenseDrafts.id, draftId), eq(expenseDrafts.status, 'pending')))
      .returning({ id: expenseDrafts.id });

    if (updated.length === 0) {
      return { error: 'Pending receipt not found or already reviewed.' };
    }

    revalidatePath('/finance/expenses');
    return {};
  } catch {
    return { error: 'Failed to discard pending receipt.' };
  }
}
