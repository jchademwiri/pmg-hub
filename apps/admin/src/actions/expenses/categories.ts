'use server';

import { z } from 'zod';
import { revalidatePath } from 'next/cache';
import { db, expenseCategories, expenses, eq, sql } from '@pmg/db';
import { getSessionOrRedirect } from '@/lib/auth';
import { hasSessionRole } from '@/lib/roles';

const ExpenseCategorySchema = z.object({
  name: z.string().min(1).max(100),
  chartAccountId: z
    .string()
    .uuid()
    .optional()
    .nullable()
    .or(z.literal('').transform(() => null)),
});

export async function createExpenseCategory(formData: FormData): Promise<{ error?: string }> {
  const session = await getSessionOrRedirect();
  if (!hasSessionRole(session, 'admin')) {
    return { error: 'Unauthorized: Admin role required.' };
  }

  try {
    const raw = Object.fromEntries(formData) as Record<string, string>;
    const result = ExpenseCategorySchema.safeParse(raw);
    if (!result.success) {
      return { error: result.error.issues[0]?.message ?? 'Validation error' };
    }
    await db.insert(expenseCategories).values({
      name: result.data.name,
      chartAccountId: result.data.chartAccountId ?? null,
    });
    revalidatePath('/finance/categories');
    revalidatePath('/finance/expenses');
    return {};
  } catch {
    return { error: 'Failed to save. Please try again.' };
  }
}

export async function updateExpenseCategory(
  id: string,
  formData: FormData,
): Promise<{ error?: string }> {
  const session = await getSessionOrRedirect();
  if (!hasSessionRole(session, 'admin')) {
    return { error: 'Unauthorized: Admin role required.' };
  }

  try {
    const raw = Object.fromEntries(formData) as Record<string, string>;
    const result = ExpenseCategorySchema.safeParse(raw);
    if (!result.success) {
      return { error: result.error.issues[0]?.message ?? 'Validation error' };
    }
    const newName = result.data.name;
    const chartAccountId =
      raw.chartAccountId !== undefined ? (result.data.chartAccountId ?? null) : undefined;

    const rows = await db.select().from(expenseCategories).where(eq(expenseCategories.id, id));
    if (rows.length === 0) return { error: 'Category not found.' };
    const oldName = rows[0]!.name;

    await db.transaction(async (tx) => {
      await tx
        .update(expenseCategories)
        .set({
          name: newName,
          ...(chartAccountId !== undefined ? { chartAccountId } : {}),
        })
        .where(eq(expenseCategories.id, id));

      if (oldName !== newName) {
        await tx.update(expenses).set({ category: newName }).where(eq(expenses.category, oldName));
      }
    });

    revalidatePath('/finance/categories');
    revalidatePath('/finance/expenses');
    return {};
  } catch {
    return { error: 'Failed to save. Please try again.' };
  }
}

export async function deleteExpenseCategory(id: string): Promise<{ error?: string }> {
  const session = await getSessionOrRedirect();
  if (!hasSessionRole(session, 'admin')) {
    return { error: 'Unauthorized: Admin role required.' };
  }

  try {
    const rows = await db.select().from(expenseCategories).where(eq(expenseCategories.id, id));
    if (rows.length === 0) {
      return { error: 'Category not found.' };
    }
    const categoryName = rows[0]!.name;

    const usageResult = await db
      .select({ count: sql<number>`count(*)::int` })
      .from(expenses)
      .where(eq(expenses.category, categoryName));

    const count = usageResult[0]?.count ?? 0;
    if (count > 0) {
      return { error: 'Category is in use by existing expenses' };
    }

    await db.delete(expenseCategories).where(eq(expenseCategories.id, id));
    revalidatePath('/finance/categories');
    revalidatePath('/finance/expenses');
    return {};
  } catch {
    return { error: 'Failed to save. Please try again.' };
  }
}
