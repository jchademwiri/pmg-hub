/**
 * Shared bot protection utilities for form submissions.
 * Checks Turnstile token, honeypot fields, and submission timing.
 *
 * All checks silently reject bots by returning `{ success: true }` to prevent
 * bots from learning what detection strategies work.
 */

interface BotCheckOptions {
  /** The honeypot field value from the form input */
  honeypot?: string | null;
  /** The timestamp field value from the form input (ISO string) */
  loadedAt?: string | null;
  /** The Turnstile token from the form input */
  turnstile?: string | null;
  /** The honeypot field name for logging (e.g. '_website', '_company_url') */
  honeypotFieldName: string;
  /** The success message to return to rejected submissions */
  successMessage: string;
}

interface BotCheckResult {
  blocked: boolean;
  response?: { success: true; message: string };
}

/**
 * Run all bot protection checks. Returns `{ blocked: true }` if the submission
 * should be silently rejected, or `{ blocked: false }` to proceed.
 */
export async function checkBotProtection(opts: BotCheckOptions): Promise<BotCheckResult> {
  const msg = opts.successMessage;

  // 1. Turnstile verification (fail closed when secret key is configured)
  const secretKey =
    (typeof process !== 'undefined' ? process.env.TURNSTILE_SECRET_KEY?.trim() : '') ?? '';
  if (secretKey) {
    if (!opts.turnstile || !opts.turnstile.trim()) {
      console.warn('[bot-check] Missing Turnstile token');
      return { blocked: true, response: { success: true, message: msg } };
    }

    try {
      const res = await fetch('https://challenges.cloudflare.com/turnstile/v0/siteverify', {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          secret: secretKey,
          response: opts.turnstile.trim(),
        }),
        signal: AbortSignal.timeout(5000),
      });
      const data = (await res.json()) as { success?: boolean };
      if (!data.success) {
        console.log('[bot-check] Turnstile verification failed');
        return { blocked: true, response: { success: true, message: msg } };
      }
    } catch (err) {
      console.error('[bot-check] Turnstile fetch error:', err);
      if (typeof process !== 'undefined' && process.env.NODE_ENV === 'production') {
        return { blocked: true, response: { success: true, message: msg } };
      }
    }
  } else if (opts.turnstile) {
    console.warn('[bot-check] TURNSTILE_SECRET_KEY not configured — skipping verification');
  }

  // 2. Honeypot: reject if filled
  if (opts.honeypot && opts.honeypot.length > 0) {
    console.log(`[bot-check] Honeypot triggered (${opts.honeypotFieldName})`);
    return { blocked: true, response: { success: true, message: msg } };
  }

  // 3. Time check: reject if < 3 seconds from page load or malformed timestamp
  if (opts.loadedAt) {
    const trimmed = opts.loadedAt.trim();
    const numericEpoch = /^\d+$/.test(trimmed) ? Number(trimmed) : NaN;
    const isoTime = /^\d{4}-\d{2}-\d{2}/.test(trimmed) ? Date.parse(trimmed) : NaN;
    const loadedTime = Number.isFinite(numericEpoch) ? numericEpoch : isoTime;
    if (!Number.isFinite(loadedTime) || loadedTime <= 0) {
      console.log(`[bot-check] Invalid loadedAt timestamp (${opts.honeypotFieldName})`);
      return { blocked: true, response: { success: true, message: msg } };
    }
    const elapsed = Date.now() - loadedTime;
    if (elapsed < 3000) {
      console.log(`[bot-check] Too fast: ${elapsed}ms`);
      return { blocked: true, response: { success: true, message: msg } };
    }
  }

  return { blocked: false };
}
