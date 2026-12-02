'use server';

import { getSessionOrRedirect } from '@/lib/auth';
import { hasSessionRole } from '@/lib/roles';
import {
  runAutomatedStatementsInternal,
  type StatementRunResult,
  type StatementRunType,
} from '@/lib/cron/internal-runners';

export type { StatementRunType, StatementRunResult };

export interface TriggerStatementsRunOptions {
  runType?: StatementRunType;
}

/**
 * Authenticated Server Action wrapper for manually triggering automated statements.
 * Cron routes must invoke `runAutomatedStatementsInternal` directly.
 */
export async function triggerAutomatedStatementsRun(
  asOfDate?: string,
  options?: TriggerStatementsRunOptions,
): Promise<StatementRunResult> {
  const session = await getSessionOrRedirect();
  if (!hasSessionRole(session, 'admin')) {
    return { success: false, error: 'Unauthorized: Admin role required.' };
  }

  return runAutomatedStatementsInternal(asOfDate, {
    runType: options?.runType,
    userId: session.user.id,
  });
}
