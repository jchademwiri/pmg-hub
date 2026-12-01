import 'server-only';
import crypto from 'node:crypto';

export const QUICK_SNAP_COOKIE_NAME = 'pmg_quick_snap';
export const QUICK_SNAP_TTL_SECONDS = 30 * 24 * 60 * 60; // 30 days

function getConfiguredPin(): string | null {
  const pin = process.env.QUICK_SNAP_PIN?.trim();
  if (!pin || !/^\d{6}$/.test(pin)) return null;
  return pin;
}

function getSigningSecret(): string | null {
  const secret = (process.env.QUICK_SNAP_SECRET || process.env.BETTER_AUTH_SECRET)?.trim();
  if (!secret) return null;
  return secret;
}

export function isQuickSnapConfigured(): boolean {
  return getConfiguredPin() !== null && getSigningSecret() !== null;
}

function sha256(value: string): Buffer {
  return crypto.createHash('sha256').update(value, 'utf8').digest();
}

/**
 * Verifies a 6-digit PIN against QUICK_SNAP_PIN using timing-safe comparison.
 * Fails closed if QUICK_SNAP_PIN is unset or malformed.
 */
export function verifyQuickSnapPin(inputPin: string): boolean {
  const configured = getConfiguredPin();
  if (!configured) return false;

  const trimmed = inputPin.trim();
  if (!/^\d{6}$/.test(trimmed)) return false;

  return crypto.timingSafeEqual(sha256(trimmed), sha256(configured));
}

function signPayload(payload: string, secret: string): string {
  return crypto
    .createHmac('sha256', secret)
    .update(`pmg-quick-snap-v1:${payload}`, 'utf8')
    .digest('hex');
}

/**
 * Creates a 30-day HMAC-signed cookie value for an unlocked Quick Snap device.
 * Includes a hash of the configured PIN so rotating QUICK_SNAP_PIN invalidates existing cookies.
 */
export function createQuickSnapToken(nowMs = Date.now()): string | null {
  const secret = getSigningSecret();
  const pin = getConfiguredPin();
  if (!secret || !pin) return null;

  const expiresAt = nowMs + QUICK_SNAP_TTL_SECONDS * 1000;
  const pinFingerprint = sha256(pin).toString('hex').slice(0, 12);
  const payload = `${expiresAt}.${pinFingerprint}`;
  const sig = signPayload(payload, secret);
  return `${payload}.${sig}`;
}

/**
 * Verifies a Quick Snap cookie token (signature, expiry, and current PIN fingerprint).
 */
export function verifyQuickSnapToken(token: string | undefined, nowMs = Date.now()): boolean {
  if (!token) return false;
  const secret = getSigningSecret();
  const pin = getConfiguredPin();
  if (!secret || !pin) return false;

  const parts = token.split('.');
  if (parts.length !== 3) return false;

  const [expiresAtStr, pinFingerprint, providedSig] = parts;
  if (!expiresAtStr || !pinFingerprint || !providedSig) return false;

  const expiresAt = Number(expiresAtStr);
  if (!Number.isFinite(expiresAt) || expiresAt <= nowMs) return false;

  const expectedPinFingerprint = sha256(pin).toString('hex').slice(0, 12);
  if (pinFingerprint !== expectedPinFingerprint) return false;

  const expectedSig = signPayload(`${expiresAtStr}.${pinFingerprint}`, secret);
  const a = Buffer.from(providedSig, 'utf8');
  const b = Buffer.from(expectedSig, 'utf8');
  if (a.length !== b.length) return false;

  return crypto.timingSafeEqual(a, b);
}
