import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

vi.mock('server-only', () => ({}));

// ── Mocks for approval server actions ─────────────────────────────────────────
const mockTxSelectWhereForUpdate = vi.fn();
const mockTxInsertReturning = vi.fn();
const mockTxUpdateWhere = vi.fn();
const mockDbUpdateReturning = vi.fn();
const mockPostExpenseJournalEntry = vi.fn();
const mockUploadReceiptToR2 = vi.fn();
const mockIsPeriodClosed = vi.fn();
const mockGetMinAllowedDate = vi.fn();
const mockGetSessionOrRedirect = vi.fn();
const mockRevalidatePath = vi.fn();

vi.mock('next/cache', () => ({
  revalidatePath: (...args: unknown[]) => mockRevalidatePath(...args),
}));

vi.mock('@/lib/auth', () => ({
  getSessionOrRedirect: () => mockGetSessionOrRedirect(),
}));

vi.mock('@/lib/date-rules', () => ({
  isPeriodClosed: (...args: unknown[]) => mockIsPeriodClosed(...args),
  getMinAllowedDate: () => mockGetMinAllowedDate(),
  getMinDateErrorMessage: (d: string) => `Period closed before ${d}`,
}));

vi.mock('@/lib/accounting/posting', () => ({
  postExpenseJournalEntry: (...args: unknown[]) => mockPostExpenseJournalEntry(...args),
}));

vi.mock('@/lib/r2', () => ({
  uploadReceiptToR2: (...args: unknown[]) => mockUploadReceiptToR2(...args),
}));

vi.mock('@pmg/db', () => {
  const tx = {
    select: () => ({
      from: () => ({
        where: () => ({
          for: () => mockTxSelectWhereForUpdate(),
        }),
      }),
    }),
    insert: () => ({
      values: (vals: unknown) => ({
        returning: () => mockTxInsertReturning(vals),
      }),
    }),
    update: () => ({
      set: (vals: unknown) => ({
        where: () => mockTxUpdateWhere(vals),
      }),
    }),
  };

  return {
    db: {
      transaction: async (cb: (t: typeof tx) => Promise<unknown>) => cb(tx),
      update: () => ({
        set: () => ({
          where: () => ({
            returning: () => mockDbUpdateReturning(),
          }),
        }),
      }),
    },
    expenses: { id: 'expenses.id' },
    expenseDrafts: { id: 'expense_drafts.id', status: 'expense_drafts.status' },
    eq: vi.fn(),
    and: vi.fn(),
  };
});

import {
  QUICK_SNAP_TTL_SECONDS,
  createQuickSnapToken,
  isQuickSnapConfigured,
  verifyQuickSnapPin,
  verifyQuickSnapToken,
} from '@/lib/quick-snap-auth';
import { approveExpenseDraft, rejectExpenseDraft } from '@/actions/expenses/drafts';

describe('quick-snap-auth (6-digit PIN + 30-day HMAC token)', () => {
  const originalPin = process.env.QUICK_SNAP_PIN;
  const originalSecret = process.env.QUICK_SNAP_SECRET;
  const originalAuthSecret = process.env.BETTER_AUTH_SECRET;

  beforeEach(() => {
    delete process.env.QUICK_SNAP_PIN;
    delete process.env.QUICK_SNAP_SECRET;
    process.env.BETTER_AUTH_SECRET = 'unit-test-only'; // gitleaks:allow
  });

  afterEach(() => {
    process.env.QUICK_SNAP_PIN = originalPin;
    process.env.QUICK_SNAP_SECRET = originalSecret;
    process.env.BETTER_AUTH_SECRET = originalAuthSecret;
  });

  it('fails closed when QUICK_SNAP_PIN is unset or not 6 digits', () => {
    expect(isQuickSnapConfigured()).toBe(false);
    expect(verifyQuickSnapPin('123456')).toBe(false);
    expect(createQuickSnapToken()).toBeNull();

    process.env.QUICK_SNAP_PIN = '1234'; // too short
    expect(isQuickSnapConfigured()).toBe(false);
    expect(verifyQuickSnapPin('1234')).toBe(false);
  });

  it('verifies a valid 6-digit PIN and rejects wrong PINs', () => {
    process.env.QUICK_SNAP_PIN = '482910';
    expect(isQuickSnapConfigured()).toBe(true);
    expect(verifyQuickSnapPin('482910')).toBe(true);
    expect(verifyQuickSnapPin(' 482910 ')).toBe(true);
    expect(verifyQuickSnapPin('000000')).toBe(false);
    expect(verifyQuickSnapPin('48291')).toBe(false);
  });

  it('creates a 30-day HMAC token that invalidates on expiry, tampering, or PIN rotation', () => {
    process.env.QUICK_SNAP_PIN = '482910';
    const now = 1_700_000_000_000;
    const token = createQuickSnapToken(now);
    expect(token).toBeTruthy();

    // Valid right now and 29 days later
    expect(verifyQuickSnapToken(token!, now + 1000)).toBe(true);
    expect(verifyQuickSnapToken(token!, now + (QUICK_SNAP_TTL_SECONDS - 60) * 1000)).toBe(true);

    // Expired after 30 days
    expect(verifyQuickSnapToken(token!, now + (QUICK_SNAP_TTL_SECONDS + 1) * 1000)).toBe(false);

    // Tampered signature rejected
    expect(verifyQuickSnapToken(`${token!}x`, now + 1000)).toBe(false);

    // Rotating PIN immediately invalidates old tokens
    process.env.QUICK_SNAP_PIN = '999999';
    expect(verifyQuickSnapToken(token!, now + 1000)).toBe(false);
  });
});

describe('approveExpenseDraft & rejectExpenseDraft', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockGetSessionOrRedirect.mockResolvedValue({
      user: { id: 'admin-1', email: 'jacob@playhousemedia.co.za', name: 'Jacob' },
    });
    mockIsPeriodClosed.mockResolvedValue(false);
    mockGetMinAllowedDate.mockResolvedValue('2026-03-01');
    mockUploadReceiptToR2.mockResolvedValue({});
  });

  it('attaches the snapped receipt to the created expense and posts to GL atomically', async () => {
    mockTxSelectWhereForUpdate.mockResolvedValue([
      {
        id: 'draft-1',
        status: 'pending',
        receiptUrl: '/api/receipts?key=receipts%2F123-slip.jpg',
        receiptFileName: 'slip.jpg',
        receiptFileSize: '42000',
      },
    ]);
    mockTxInsertReturning.mockResolvedValue([{ id: 'exp-99' }]);
    mockPostExpenseJournalEntry.mockResolvedValue({ journalEntryId: 'je-1' });
    mockTxUpdateWhere.mockResolvedValue(undefined);

    const fd = new FormData();
    fd.set('date', '2026-11-30');
    fd.set('divisionId', '11111111-1111-4111-8111-111111111111');
    fd.set('category', 'Stationery');
    fd.set('amount', '245.50');
    fd.set('description', 'Makro paper');

    const res = await approveExpenseDraft('draft-1', fd);

    expect(res.error).toBeUndefined();
    expect(res.expenseId).toBe('exp-99');
    expect(mockTxInsertReturning).toHaveBeenCalledWith(
      expect.objectContaining({
        amount: '245.5',
        category: 'Stationery',
        receiptUrl: '/api/receipts?key=receipts%2F123-slip.jpg',
        receiptFileName: 'slip.jpg',
        receiptFileSize: '42000',
      }),
    );
    expect(mockPostExpenseJournalEntry).toHaveBeenCalledWith(
      expect.objectContaining({
        expenseId: 'exp-99',
        amount: 245.5,
        category: 'Stationery',
      }),
    );
    expect(mockTxUpdateWhere).toHaveBeenCalledWith(
      expect.objectContaining({
        status: 'approved',
        approvedExpenseId: 'exp-99',
        reviewedBy: 'jacob@playhousemedia.co.za',
      }),
    );
  });

  it('requires a valid positive amount on approval', async () => {
    const fd = new FormData();
    fd.set('date', '2026-11-30');
    fd.set('divisionId', '11111111-1111-4111-8111-111111111111');
    fd.set('category', 'Stationery');
    fd.set('amount', '');

    const res = await approveExpenseDraft('draft-1', fd);
    expect(res.error).toBeTruthy();
    expect(mockTxInsertReturning).not.toHaveBeenCalled();
  });

  it('prevents double-approval if draft is already approved or rejected', async () => {
    mockTxSelectWhereForUpdate.mockResolvedValue([
      { id: 'draft-1', status: 'approved', receiptUrl: null },
    ]);

    const fd = new FormData();
    fd.set('date', '2026-11-30');
    fd.set('divisionId', '11111111-1111-4111-8111-111111111111');
    fd.set('category', 'Stationery');
    fd.set('amount', '100.00');

    const res = await approveExpenseDraft('draft-1', fd);
    expect(res.error).toMatch(/already been approved or discarded/i);
    expect(mockTxInsertReturning).not.toHaveBeenCalled();
  });

  it('discards a pending receipt without touching expenses or GL', async () => {
    mockDbUpdateReturning.mockResolvedValue([{ id: 'draft-1' }]);
    const res = await rejectExpenseDraft('draft-1');
    expect(res.error).toBeUndefined();
    expect(mockPostExpenseJournalEntry).not.toHaveBeenCalled();
  });
});
