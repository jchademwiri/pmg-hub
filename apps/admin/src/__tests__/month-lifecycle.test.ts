import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('server-only', () => ({}));

vi.mock('next/cache', () => ({
  revalidatePath: vi.fn(),
}));

const mockSession = {
  user: { id: 'admin-user-1', name: 'Admin', role: 'admin' },
};

vi.mock('@/lib/auth', () => ({
  getSessionOrRedirect: vi.fn(async () => mockSession),
  requireRole: vi.fn((session, role) => role === 'admin' || role === 'superadmin'),
}));

vi.mock('@pmg/db', () => ({
  getSnapshotByPeriod: vi.fn(),
  getFinancialSummaryForPeriod: vi.fn(),
  insertSnapshot: vi.fn(),
  deleteSnapshot: vi.fn(),
  closePeriod: vi.fn(),
  reopenPeriod: vi.fn(),
  getUncategorizedExpensesCount: vi.fn().mockResolvedValue(0),
  getDraftInvoicesCount: vi.fn().mockResolvedValue(0),
  getPeriodTotals: vi.fn().mockResolvedValue({ income: 5000, expenses: 699 }),
  getReconciliationForPeriod: vi.fn().mockResolvedValue({
    period: '2026-03',
    chequeRecord: { status: 'reconciled' },
    savingsRecord: { status: 'reconciled' },
    taxReserveRecord: null,
    isChequeReconciled: true,
    isSavingsReconciled: true,
    isFullyReconciled: true,
  }),
}));

const mockSendEmail = vi.fn().mockResolvedValue({ data: { id: 'email-1' }, error: null });

vi.mock('@pmg/emails', () => ({
  createEmailClient: vi.fn(() => mockSendEmail),
  DEFAULT_EMAIL_FROM: 'noreply@playhousemedia.co.za',
  DEFAULT_REPLY_TO: 'info@playhousemedia.co.za',
  DEFAULT_ADMIN_EMAIL: 'admin@playhousemedia.co.za',
}));

import {
  closeMonth,
  reopenMonth,
  autoClosePreviousMonthIfNeeded,
} from '@/actions/accounting/snapshots';
import {
  getSnapshotByPeriod,
  getFinancialSummaryForPeriod,
  insertSnapshot,
  deleteSnapshot,
  closePeriod,
  reopenPeriod,
  getUncategorizedExpensesCount,
  getDraftInvoicesCount,
  getPeriodTotals,
  getReconciliationForPeriod,
} from '@pmg/db';

describe('Accounting Month Lifecycle Actions', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    process.env.ADMIN_ACTION_PASSWORD = 'test-admin-password';
    vi.mocked(getUncategorizedExpensesCount).mockResolvedValue(0);
    vi.mocked(getDraftInvoicesCount).mockResolvedValue(0);
    vi.mocked(getPeriodTotals).mockResolvedValue({ income: 5000, expenses: 699 });
    vi.mocked(getReconciliationForPeriod).mockResolvedValue({
      period: '2026-03',
      chequeRecord: { status: 'reconciled' } as any,
      savingsRecord: { status: 'reconciled' } as any,
      taxReserveRecord: null,
      isChequeReconciled: true,
      isSavingsReconciled: true,
      isFullyReconciled: true,
    });
  });

  describe('closeMonth', () => {
    it('disallows closing the current month or future months', async () => {
      const now = new Date();
      const currentPeriod = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
      const futurePeriod = `${now.getFullYear() + 1}-01`;

      const currentRes = await closeMonth(currentPeriod);
      expect(currentRes).toHaveProperty('error');
      expect((currentRes as { error: string }).error).toContain(
        'cannot be closed until it has concluded',
      );

      const futureRes = await closeMonth(futurePeriod);
      expect(futureRes).toHaveProperty('error');
      expect((futureRes as { error: string }).error).toContain(
        'cannot be closed until it has concluded',
      );
    });

    it('blocks closing a past month and names both unreconciled accounts', async () => {
      vi.mocked(getSnapshotByPeriod).mockResolvedValue(null);
      vi.mocked(getReconciliationForPeriod).mockResolvedValue({
        period: '2026-03',
        chequeRecord: null,
        savingsRecord: null,
        taxReserveRecord: null,
        isChequeReconciled: false,
        isSavingsReconciled: false,
        isFullyReconciled: false,
      });

      const res = await closeMonth('2026-03');
      expect(res).toHaveProperty('error');
      expect((res as { error: string }).error).toContain('1010 Cheque Account');
      expect((res as { error: string }).error).toContain('1020 Savings Account');
      expect(insertSnapshot).not.toHaveBeenCalled();
      expect(closePeriod).not.toHaveBeenCalled();
    });

    it('blocks closing a past month when the savings-account reconciliation is missing', async () => {
      vi.mocked(getSnapshotByPeriod).mockResolvedValue(null);
      vi.mocked(getReconciliationForPeriod).mockResolvedValue({
        period: '2026-03',
        chequeRecord: { status: 'reconciled' } as any,
        savingsRecord: null,
        taxReserveRecord: null,
        isChequeReconciled: true,
        isSavingsReconciled: false,
        isFullyReconciled: false,
      });

      const res = await closeMonth('2026-03');
      expect(res).toHaveProperty('error');
      expect((res as { error: string }).error).toContain('1020 Savings Account');
      expect((res as { error: string }).error).not.toContain('1010 Cheque Account');
      expect(insertSnapshot).not.toHaveBeenCalled();
      expect(closePeriod).not.toHaveBeenCalled();
    });

    it('names the cheque account when its reconciliation has a variance', async () => {
      vi.mocked(getSnapshotByPeriod).mockResolvedValue(null);
      vi.mocked(getReconciliationForPeriod).mockResolvedValue({
        period: '2026-03',
        chequeRecord: { status: 'variance' } as any,
        savingsRecord: { status: 'reconciled' } as any,
        taxReserveRecord: null,
        isChequeReconciled: false,
        isSavingsReconciled: true,
        isFullyReconciled: false,
      });

      const res = await closeMonth('2026-03');
      expect((res as { error: string }).error).toContain(
        '1010 Cheque Account has an unresolved bank reconciliation variance.',
      );
      expect((res as { error: string }).error).not.toContain('1020 Savings Account');
      expect(insertSnapshot).not.toHaveBeenCalled();
      expect(closePeriod).not.toHaveBeenCalled();
    });

    it('allows closing a valid unclosed past month', async () => {
      vi.mocked(getSnapshotByPeriod).mockResolvedValue(null);
      vi.mocked(getFinancialSummaryForPeriod).mockResolvedValue({
        revenue: 0,
        cashCollected: 0,
        expenses: 0,
        pmgShare: 0,
        profitPool: 0,
        collectionRate: 0,
      });

      const res = await closeMonth('2026-03');
      expect(res).toEqual({});
      expect(insertSnapshot).toHaveBeenCalledWith(
        '2026-03',
        expect.objectContaining({ revenue: 0, expenses: 0 }),
        expect.objectContaining({ createdBy: 'admin-user-1' }),
      );
      expect(closePeriod).toHaveBeenCalledWith('2026-03', 'admin-user-1');
    });

    it('returns error if past month is already closed', async () => {
      vi.mocked(getSnapshotByPeriod).mockResolvedValue({
        id: 'snap-1',
        period: '2026-03',
        revenue: '0',
        cashCollected: '0',
        expenses: '0',
        pmgShare: '0',
        profitPool: '0',
        createdBy: 'admin-user-1',
        status: 'locked',
        notes: null,
        closedAt: new Date(),
        createdAt: new Date(),
      });

      const res = await closeMonth('2026-03');
      expect(res).toEqual({ error: 'Month already closed' });
      expect(insertSnapshot).not.toHaveBeenCalled();
    });
  });

  describe('reopenMonth', () => {
    it('rejects with error if admin password is missing or invalid', async () => {
      const emptyRes = await reopenMonth('2026-03', '');
      expect(emptyRes).toEqual({ error: 'Admin password is required.' });

      const wrongRes = await reopenMonth('2026-03', 'incorrect-password');
      expect(wrongRes).toEqual({ error: 'Invalid admin password.' });
      expect(deleteSnapshot).not.toHaveBeenCalled();
      expect(reopenPeriod).not.toHaveBeenCalled();
    });

    it('reopens month successfully when correct admin password is provided', async () => {
      vi.mocked(getSnapshotByPeriod).mockResolvedValue({
        id: 'snap-1',
        period: '2026-03',
        revenue: '0',
        cashCollected: '0',
        expenses: '0',
        pmgShare: '0',
        profitPool: '0',
        createdBy: 'admin-user-1',
        status: 'locked',
        notes: null,
        closedAt: new Date(),
        createdAt: new Date(),
      });

      const res = await reopenMonth('2026-03', 'test-admin-password');
      expect(res).toEqual({ success: true });
      expect(deleteSnapshot).toHaveBeenCalledWith('2026-03');
      expect(reopenPeriod).toHaveBeenCalledWith('2026-03');
    });

    it('returns error when trying to reopen a month that is not closed', async () => {
      vi.mocked(getSnapshotByPeriod).mockResolvedValue(null);

      const res = await reopenMonth('2026-03', 'test-admin-password');
      expect(res).toEqual({ error: 'This month is not currently closed.' });
      expect(deleteSnapshot).not.toHaveBeenCalled();
    });
  });

  describe('autoClosePreviousMonthIfNeeded', () => {
    it('closes eligible periods through performMonthClose and writes their snapshots', async () => {
      vi.useFakeTimers();
      try {
        // 6 April 2026 -> only March 2026 is eligible
        vi.setSystemTime(new Date('2026-04-06T08:00:00Z'));
        vi.mocked(getSnapshotByPeriod).mockResolvedValue(null);
        vi.mocked(getFinancialSummaryForPeriod).mockResolvedValue({
          revenue: 12000,
          cashCollected: 10000,
          expenses: 3000,
          pmgShare: 0,
          profitPool: 9000,
          collectionRate: 83.33,
        });

        const res = await autoClosePreviousMonthIfNeeded();

        expect(res.closed).toEqual(['2026-03']);
        expect(res.skipped).toEqual([]);
        expect(insertSnapshot).toHaveBeenCalledWith(
          '2026-03',
          expect.objectContaining({ revenue: 12000, expenses: 3000 }),
          { createdBy: 'system' },
        );
        expect(closePeriod).toHaveBeenCalledWith('2026-03', 'system');
      } finally {
        vi.useRealTimers();
      }
    });

    it('skips periods whose savings account is unreconciled and sends an email notification via Resend', async () => {
      vi.useFakeTimers();
      const prevResendKey = process.env.PMG_RESEND_API_KEY;
      process.env.PMG_RESEND_API_KEY = 're_test_key';

      try {
        // 6 April 2026 (day >= 5) -> checks March 2026 (start of FY)
        vi.setSystemTime(new Date('2026-04-06T08:00:00Z'));
        vi.mocked(getSnapshotByPeriod).mockResolvedValue(null);
        vi.mocked(getReconciliationForPeriod).mockResolvedValue({
          period: '2026-03',
          chequeRecord: { status: 'reconciled' } as any,
          savingsRecord: null,
          taxReserveRecord: null,
          isChequeReconciled: true,
          isSavingsReconciled: false,
          isFullyReconciled: false,
        });

        const res = await autoClosePreviousMonthIfNeeded();

        expect(res.closed).toEqual([]);
        expect(res.skipped).toHaveLength(1);
        expect(res.skipped[0].period).toBe('2026-03');
        expect(res.skipped[0].blockers[0]).toContain('1020 Savings Account');
        expect(insertSnapshot).not.toHaveBeenCalled();
        expect(closePeriod).not.toHaveBeenCalled();

        expect(mockSendEmail).toHaveBeenCalledTimes(1);
        expect(mockSendEmail).toHaveBeenCalledWith(
          expect.objectContaining({
            to: 'admin@playhousemedia.co.za',
            subject: 'Action Required: Auto-close skipped for 2026-03',
            idempotencyKey: 'auto-close-skipped-2026-04-06-2026-03',
            react: expect.anything(),
          }),
        );
      } finally {
        vi.useRealTimers();
        if (prevResendKey === undefined) {
          delete process.env.PMG_RESEND_API_KEY;
        } else {
          process.env.PMG_RESEND_API_KEY = prevResendKey;
        }
      }
    });
  });
});
