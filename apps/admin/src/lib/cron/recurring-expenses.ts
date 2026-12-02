import 'server-only';

import { revalidatePath } from 'next/cache';
import { getDb, recurringExpenses, expenses, eq, and, sql } from '@pmg/db';
import { postExpenseJournalEntry } from '@/lib/accounting/posting';
import { getSASTToday } from '@/lib/format';
import { advanceNextRunDate, type RecurringFrequency } from '@/lib/recurring-schedule';

export interface RecurringExpensesAutoPostResult {
  success: boolean;
  date: string;
  dueCount: number;
  postedCount: number;
  skippedCount: number;
  postedExpenseIds: string[];
  errors: string[];
}

/**
 * Automatically records expenses and posts GL entries for active outbound
 * recurring subscriptions that have `autoPost = true` and `nextDueDate <= todaySAST`.
 * Each subscription runs inside its own atomic `db.transaction` with a row lock
 * and an idempotency check on `[Auto: <subscriptionId>]`.
 */
export async function autoPostRecurringExpenses(
  asOfDate?: string,
): Promise<RecurringExpensesAutoPostResult> {
  const todayStr = asOfDate || getSASTToday();
  const db = getDb();

  const dueSubscriptions = await db
    .select()
    .from(recurringExpenses)
    .where(
      and(
        eq(recurringExpenses.status, 'active'),
        eq(recurringExpenses.autoPost, true),
        sql`${recurringExpenses.nextDueDate} <= ${todayStr}::date`,
      ),
    );

  if (dueSubscriptions.length === 0) {
    return {
      success: true,
      date: todayStr,
      dueCount: 0,
      postedCount: 0,
      skippedCount: 0,
      postedExpenseIds: [],
      errors: [],
    };
  }

  let postedCount = 0;
  let skippedCount = 0;
  const postedExpenseIds: string[] = [];
  const errors: string[] = [];

  for (const sub of dueSubscriptions) {
    try {
      const outcome = await db.transaction(async (tx) => {
        const [locked] = await tx
          .select()
          .from(recurringExpenses)
          .where(eq(recurringExpenses.id, sub.id))
          .for('update');

        if (!locked || locked.status !== 'active' || !locked.autoPost) {
          return { status: 'skipped' as const };
        }

        const postDate = String(locked.nextDueDate).slice(0, 10);
        if (postDate > todayStr) {
          return { status: 'skipped' as const };
        }

        const amountNum = parseFloat(locked.amount);
        if (!Number.isFinite(amountNum) || amountNum <= 0) {
          throw new Error(`Invalid subscription amount for ${locked.vendorName} (${locked.id}).`);
        }
        const amountStr = amountNum.toFixed(2);
        const marker = `[Auto: ${locked.id}]`;

        // Idempotency guard: skip if an auto-posted expense already exists for this due date
        const [existing] = await tx
          .select({ id: expenses.id })
          .from(expenses)
          .where(
            and(
              eq(expenses.divisionId, locked.divisionId),
              eq(expenses.category, locked.category),
              eq(expenses.amount, amountStr),
              sql`${expenses.date} = ${postDate}::date`,
              sql`${expenses.description} LIKE ${`%${marker}%`}`,
            ),
          )
          .limit(1);

        if (existing) {
          const nextDate = advanceNextRunDate(
            postDate,
            locked.billingCycleDay,
            (locked.frequency as RecurringFrequency) || 'monthly',
          );
          await tx
            .update(recurringExpenses)
            .set({
              lastPaidDate: postDate,
              nextDueDate: nextDate,
              updatedAt: new Date(),
            })
            .where(eq(recurringExpenses.id, locked.id));
          return { status: 'skipped' as const };
        }

        const baseDesc = locked.notes?.trim()
          ? `${locked.vendorName.trim()} — ${locked.notes.trim()}`
          : locked.vendorName.trim();
        const expenseDescription = `${baseDesc} ${marker}`;

        const [exp] = await tx
          .insert(expenses)
          .values({
            divisionId: locked.divisionId,
            clientId: locked.clientId ?? null,
            date: postDate,
            category: locked.category,
            description: expenseDescription,
            amount: amountStr,
          })
          .returning({ id: expenses.id });

        if (!exp) {
          throw new Error(`Failed to insert expense for subscription ${locked.id}.`);
        }

        const journalRes = await postExpenseJournalEntry({
          expenseId: exp.id,
          amount: amountNum,
          date: postDate,
          category: locked.category,
          description: `Subscription: ${expenseDescription}`,
          divisionId: locked.divisionId,
          tx,
        });

        if (journalRes.error) {
          throw new Error(journalRes.error);
        }

        const nextDate = advanceNextRunDate(
          postDate,
          locked.billingCycleDay,
          (locked.frequency as RecurringFrequency) || 'monthly',
        );

        await tx
          .update(recurringExpenses)
          .set({
            lastPaidDate: postDate,
            nextDueDate: nextDate,
            updatedAt: new Date(),
          })
          .where(eq(recurringExpenses.id, locked.id));

        return { status: 'posted' as const, expenseId: exp.id };
      });

      if (outcome.status === 'posted') {
        postedCount++;
        postedExpenseIds.push(outcome.expenseId);
      } else {
        skippedCount++;
      }
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      console.error(`[CRON:RECURRING_EXPENSES] Failed subscription ${sub.id}:`, err);
      errors.push(`${sub.vendorName} (${sub.id}): ${msg}`);
    }
  }

  if (postedCount > 0) {
    try {
      revalidatePath('/finance/expenses');
      revalidatePath('/finance/recurring');
      revalidatePath('/finance/overview');
      revalidatePath('/accounting/journals');
      revalidatePath('/dashboard');
    } catch {
      // Ignore outside Next.js request context
    }
  }

  return {
    success: errors.length === 0,
    date: todayStr,
    dueCount: dueSubscriptions.length,
    postedCount,
    skippedCount,
    postedExpenseIds,
    errors,
  };
}
