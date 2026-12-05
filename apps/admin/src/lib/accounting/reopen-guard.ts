import crypto from 'node:crypto';
import { checkRateLimit, getClientIp } from '@/lib/rate-limit';

const PERIOD_PATTERN = /^\d{4}-\d{2}$/;

/**
 * Shared authorization gate for reopening a closed accounting month.
 *
 * Both entry points — `reopenMonth()` (insights/snapshots) and
 * `reopenAccountingPeriod()` (accounting/periods) — funnel through this so the
 * second page cannot become a weaker way around the controls on the first:
 * the admin password must be configured and correct (timing-safe compare), and
 * both share the same per-user + IP rate-limit budget, so switching pages does
 * not buy extra attempts.
 */
export async function authorizePeriodReopen(
  userId: string,
  period: string,
  adminPassword: string,
): Promise<{ error?: string }> {
  if (!PERIOD_PATTERN.test(period)) {
    return { error: 'Period must be YYYY-MM' };
  }

  if (!adminPassword || typeof adminPassword !== 'string') {
    return { error: 'Admin password is required.' };
  }

  const ip = await getClientIp().catch(() => 'unknown');
  const limitRes = await checkRateLimit(`reopen-month:${userId}:${ip}`, 5, '15 m');
  if (!limitRes.success) {
    return { error: 'Too many attempts. Please try again later.' };
  }

  const configuredPassword = process.env.ADMIN_ACTION_PASSWORD?.trim();
  if (!configuredPassword) {
    return { error: 'ADMIN_ACTION_PASSWORD is not configured on the server.' };
  }

  const expectedBuf = Buffer.from(configuredPassword);
  const actualBuf = Buffer.from(adminPassword);

  if (expectedBuf.length !== actualBuf.length || !crypto.timingSafeEqual(actualBuf, expectedBuf)) {
    return { error: 'Invalid admin password.' };
  }

  return {};
}
