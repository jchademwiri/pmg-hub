'use server';

import { getSessionOrRedirect } from '@/lib/auth';
import { hasSessionRole } from '@/lib/roles';
import { runBillingDigestInternal, type BillingDigestResult } from '@/lib/cron/internal-runners';

export interface GenerateBillingDigestOptions {
  force?: boolean;
}

export type { BillingDigestResult };

/**
 * Authenticated Server Action wrapper for manually triggering the billing digest.
 * Cron routes must invoke `runBillingDigestInternal` directly.
 */
export async function generateAndSendBillingDigest(
  asOfDate?: string,
  options?: GenerateBillingDigestOptions,
): Promise<BillingDigestResult> {
  const session = await getSessionOrRedirect();
  if (!hasSessionRole(session, 'admin')) {
    return {
      success: false,
      error: 'Unauthorized: Admin role required.',
      dispatchesCount: 0,
      skippedCount: 0,
      errorsCount: 0,
    };
  }

  return runBillingDigestInternal(asOfDate, {
    force: options?.force,
    sentByUserId: session.user.id,
  });
}
