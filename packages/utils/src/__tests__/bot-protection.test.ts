import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { checkBotProtection } from '../bot-protection';

describe('checkBotProtection', () => {
  const originalEnv = { ...process.env };

  beforeEach(() => {
    delete process.env.TURNSTILE_SECRET_KEY;
    vi.restoreAllMocks();
  });

  afterEach(() => {
    process.env = { ...originalEnv };
  });

  it('blocks submissions that trigger the honeypot field', async () => {
    const res = await checkBotProtection({
      honeypot: 'http://spam.example',
      honeypotFieldName: '_company_url',
      successMessage: 'Submission received.',
    });
    expect(res.blocked).toBe(true);
    expect(res.response?.success).toBe(true);
  });

  it('rejects non-numeric, NaN, and unparseable _loadedAt timestamps', async () => {
    const invalidValues = ['not-a-date', 'NaN', '0', '-5', 'abc123'];
    for (const val of invalidValues) {
      const res = await checkBotProtection({
        loadedAt: val,
        honeypotFieldName: '_company_url',
        successMessage: 'Submission received.',
      });
      expect(res.blocked).toBe(true);
    }
  });

  it('blocks submissions faster than 3 seconds and allows submissions after 5 seconds (ISO and numeric epoch)', async () => {
    const tooFast = new Date(Date.now() - 1000).toISOString();
    expect(
      (
        await checkBotProtection({
          loadedAt: tooFast,
          honeypotFieldName: '_company_url',
          successMessage: 'Submission received.',
        })
      ).blocked,
    ).toBe(true);

    const validIso = new Date(Date.now() - 5000).toISOString();
    expect(
      (
        await checkBotProtection({
          loadedAt: validIso,
          honeypotFieldName: '_company_url',
          successMessage: 'Submission received.',
        })
      ).blocked,
    ).toBe(false);

    const validNumeric = String(Date.now() - 5000);
    expect(
      (
        await checkBotProtection({
          loadedAt: validNumeric,
          honeypotFieldName: '_company_url',
          successMessage: 'Submission received.',
        })
      ).blocked,
    ).toBe(false);
  });

  it('fails closed when TURNSTILE_SECRET_KEY is configured and token is missing or fails verification', async () => {
    process.env.TURNSTILE_SECRET_KEY = 'secret-key-test';

    const missingToken = await checkBotProtection({
      loadedAt: new Date(Date.now() - 5000).toISOString(),
      turnstile: '',
      honeypotFieldName: '_company_url',
      successMessage: 'Submission received.',
    });
    expect(missingToken.blocked).toBe(true);

    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({
        json: async () => ({ success: false }),
      }),
    );

    const rejectedToken = await checkBotProtection({
      loadedAt: new Date(Date.now() - 5000).toISOString(),
      turnstile: 'bad-token',
      honeypotFieldName: '_company_url',
      successMessage: 'Submission received.',
    });
    expect(rejectedToken.blocked).toBe(true);
  });

  it('fails closed in production when Turnstile siteverify throws a network error', async () => {
    process.env.TURNSTILE_SECRET_KEY = 'secret-key-test';
    process.env.NODE_ENV = 'production';
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('network timeout')));

    const res = await checkBotProtection({
      loadedAt: new Date(Date.now() - 5000).toISOString(),
      turnstile: 'valid-token',
      honeypotFieldName: '_company_url',
      successMessage: 'Submission received.',
    });
    expect(res.blocked).toBe(true);
  });
});
