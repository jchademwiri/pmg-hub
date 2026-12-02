'use server';

import { z } from 'zod';
import { revalidatePath } from 'next/cache';
import {
  db,
  savingsGoals,
  savingsContributions,
  assets,
  eq,
  sql,
  getSavingsGoalById,
} from '@pmg/db';
import { getSessionOrRedirect } from '@/lib/auth';
import { hasSessionRole } from '@/lib/roles';
import { postAssetPurchaseJournalEntry } from '@/lib/accounting/posting';

const GoalSchema = z.object({
  name: z.string().min(1).max(200),
  description: z.string().optional(),
  targetAmount: z.coerce.number().positive(),
  actualPrice: z
    .string()
    .optional()
    .transform((v) => (v === '' || v === undefined ? undefined : Number(v)))
    .refine((v) => v === undefined || (!isNaN(v) && v >= 0), 'Price must be a positive number'),
  vendor: z.string().optional(),
  productUrl: z.string().optional(),
  spendTrackerKey: z
    .string()
    .optional()
    .transform((v) => (v === '' || v === 'none' ? undefined : v)),
  targetDate: z
    .string()
    .optional()
    .transform((v) => (v === '' ? undefined : v)),
  notes: z.string().optional(),
});

const ContributionSchema = z.object({
  goalId: z.string().uuid(),
  type: z.enum(['deposit', 'withdrawal']).default('deposit'),
  contributionDate: z.string().min(1),
  amount: z.coerce.number().positive(),
  notes: z.string().optional(),
});

function revalidate(goalId?: string) {
  revalidatePath('/savings');
  if (goalId) revalidatePath(`/savings/${goalId}`);
}

export async function createSavingsGoal(formData: FormData): Promise<{ error?: string }> {
  const session = await getSessionOrRedirect();
  if (!hasSessionRole(session, 'admin')) {
    return { error: 'Unauthorized: Admin role required.' };
  }
  try {
    const parsed = GoalSchema.safeParse(Object.fromEntries(formData));
    if (!parsed.success) {
      return { error: parsed.error.issues[0]?.message ?? 'Validation error' };
    }
    const d = parsed.data;

    await db.insert(savingsGoals).values({
      name: d.name,
      description: d.description || null,
      targetAmount: String(d.targetAmount),
      actualPrice: d.actualPrice !== undefined ? String(d.actualPrice) : null,
      vendor: d.vendor || null,
      productUrl: d.productUrl || null,
      spendTrackerKey: d.spendTrackerKey || null,
      targetDate: d.targetDate || null,
      notes: d.notes || null,
    });

    revalidate();
    return {};
  } catch {
    return { error: 'Failed to save. Please try again.' };
  }
}

export async function updateSavingsGoal(
  id: string,
  formData: FormData,
): Promise<{ error?: string }> {
  const session = await getSessionOrRedirect();
  if (!hasSessionRole(session, 'admin')) {
    return { error: 'Unauthorized: Admin role required.' };
  }
  try {
    const parsed = GoalSchema.safeParse(Object.fromEntries(formData));
    if (!parsed.success) {
      return { error: parsed.error.issues[0]?.message ?? 'Validation error' };
    }
    const d = parsed.data;

    await db
      .update(savingsGoals)
      .set({
        name: d.name,
        description: d.description || null,
        targetAmount: String(d.targetAmount),
        actualPrice: d.actualPrice !== undefined ? String(d.actualPrice) : null,
        vendor: d.vendor || null,
        productUrl: d.productUrl || null,
        spendTrackerKey: d.spendTrackerKey || null,
        targetDate: d.targetDate || null,
        notes: d.notes || null,
        updatedAt: new Date(),
      })
      .where(eq(savingsGoals.id, id));

    revalidate(id);
    return {};
  } catch {
    return { error: 'Failed to save. Please try again.' };
  }
}

/** Deletes the goal and, by cascade, its contribution history. */
export async function deleteSavingsGoal(id: string): Promise<{ error?: string }> {
  const session = await getSessionOrRedirect();
  if (!hasSessionRole(session, 'admin')) {
    return { error: 'Unauthorized: Admin role required.' };
  }
  try {
    await db.delete(savingsGoals).where(eq(savingsGoals.id, id));
    revalidate();
    return {};
  } catch {
    return { error: 'Failed to delete. Please try again.' };
  }
}

export async function addContribution(formData: FormData): Promise<{ error?: string }> {
  const session = await getSessionOrRedirect();
  if (!hasSessionRole(session, 'admin')) {
    return { error: 'Unauthorized: Admin role required.' };
  }
  try {
    const parsed = ContributionSchema.safeParse(Object.fromEntries(formData));
    if (!parsed.success) {
      return { error: parsed.error.issues[0]?.message ?? 'Validation error' };
    }
    const d = parsed.data;

    // The balance check and the insert must be one atomic unit: two
    // concurrent withdrawal submissions could otherwise both read the same
    // `saved` total, both pass the check, and both insert, taking the
    // balance negative. `FOR UPDATE` locks the goal row so the second
    // transaction blocks until the first commits and re-reads a balance that
    // already reflects it.
    const result = await db.transaction(async (tx) => {
      const lockedGoal = await tx
        .select({ id: savingsGoals.id })
        .from(savingsGoals)
        .where(eq(savingsGoals.id, d.goalId))
        .for('update');
      if (lockedGoal.length === 0) return { error: 'Goal not found.' };

      if (d.type === 'withdrawal') {
        const [row] = await tx
          .select({
            saved: sql<string>`COALESCE(SUM(CASE WHEN ${savingsContributions.type} = 'withdrawal' THEN -${savingsContributions.amount} ELSE ${savingsContributions.amount} END), 0)`,
          })
          .from(savingsContributions)
          .where(eq(savingsContributions.goalId, d.goalId));
        const saved = Number(row?.saved ?? 0);
        if (d.amount > saved) {
          return { error: `Cannot withdraw more than the R${saved.toFixed(2)} saved.` };
        }
      }

      await tx.insert(savingsContributions).values({
        goalId: d.goalId,
        type: d.type,
        contributionDate: d.contributionDate,
        amount: String(d.amount),
        notes: d.notes || null,
      });

      return {};
    });

    if (result.error) return result;

    revalidate(d.goalId);
    return {};
  } catch {
    return { error: 'Failed to save. Please try again.' };
  }
}

export async function deleteContribution(id: string, goalId: string): Promise<{ error?: string }> {
  const session = await getSessionOrRedirect();
  if (!hasSessionRole(session, 'admin')) {
    return { error: 'Unauthorized: Admin role required.' };
  }
  try {
    await db.delete(savingsContributions).where(eq(savingsContributions.id, id));
    revalidate(goalId);
    return {};
  } catch {
    return { error: 'Failed to delete. Please try again.' };
  }
}

/**
 * Marks a goal purchased and registers it in the assets register.
 *
 * This is the hand-off into `assets` - the goal keeps its contribution history
 * and back-links to the new asset row, so nothing is lost and the savings
 * module can still be removed independently afterwards.
 */
export async function convertGoalToAsset(
  id: string,
  formData: FormData,
): Promise<{ error?: string; warning?: string; assetId?: string }> {
  const session = await getSessionOrRedirect();
  if (!hasSessionRole(session, 'admin')) {
    return { error: 'Unauthorized: Admin role required.' };
  }
  try {
    const schema = z.object({
      acquisitionDate: z.string().min(1),
      cost: z.coerce.number().nonnegative(),
      category: z.string().min(1),
      serialNumber: z.string().optional(),
      location: z.string().optional(),
      postToAccounting: z
        .string()
        .optional()
        .transform((v) => v !== 'false'),
    });
    const parsed = schema.safeParse(Object.fromEntries(formData));
    if (!parsed.success) {
      return { error: parsed.error.issues[0]?.message ?? 'Validation error' };
    }
    const d = parsed.data;

    const goal = await getSavingsGoalById(id);
    if (!goal) return { error: 'Goal not found.' };
    if (goal.assetId) return { error: 'This goal has already been added to the asset register.' };

    const assetId = await db.transaction(async (tx) => {
      const [asset] = await tx
        .insert(assets)
        .values({
          kind: 'fixed_asset',
          name: goal.name,
          category: d.category,
          acquisitionDate: d.acquisitionDate,
          cost: String(d.cost),
          serialNumber: d.serialNumber || null,
          location: d.location || null,
          notes: goal.notes || null,
        })
        .returning({ id: assets.id });

      await tx
        .update(savingsGoals)
        .set({
          status: 'purchased',
          purchasedAt: d.acquisitionDate,
          assetId: asset!.id,
          updatedAt: new Date(),
        })
        .where(eq(savingsGoals.id, id));

      return asset!.id;
    });

    let warning: string | undefined;
    if (d.postToAccounting && d.cost > 0) {
      const journalResult = await postAssetPurchaseJournalEntry({
        assetId,
        name: goal.name,
        cost: d.cost,
        date: d.acquisitionDate,
      });
      if (journalResult.error) {
        console.warn('Converted asset purchase auto-post warning:', journalResult.error);
        warning = `Asset registered, but GL journal was not posted: ${journalResult.error}`;
      }
    }

    revalidate(id);
    revalidatePath('/assets');
    revalidatePath('/finance');
    revalidatePath('/accounting');
    revalidatePath('/accounting/journals');
    revalidatePath('/accounting/trial-balance');
    revalidatePath('/accounting/general-ledger');
    revalidatePath('/accounting/profit-and-loss');
    return { assetId, ...(warning ? { warning } : {}) };
  } catch {
    return { error: 'Failed to save. Please try again.' };
  }
}
