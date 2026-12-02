'use server';

import { revalidatePath } from 'next/cache';
import { getSessionOrRedirect } from '@/lib/auth';
import { hasSessionRole } from '@/lib/roles';
import { reorderProjectQueue as reorderProjectQueueDb } from '@pmg/db';

/**
 * Reorder the tender queue by setting sort_order for each tender.
 * Accepts an ordered array of tender IDs — the first item gets sort_order=1, second gets 2, etc.
 */
export async function reorderProjectQueue(orderedIds: string[]): Promise<{ error?: string }> {
  const session = await getSessionOrRedirect();
  if (!hasSessionRole(session, 'admin')) {
    return { error: 'Unauthorized: Admin role required.' };
  }

  try {
    await reorderProjectQueueDb(orderedIds);
    revalidatePath('/projects');
    return {};
  } catch (e) {
    console.error('reorderProjectQueue failed:', e);
    return { error: 'Failed to reorder queue.' };
  }
}
