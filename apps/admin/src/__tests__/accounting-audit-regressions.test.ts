import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('server-only', () => ({}));
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.mock('@/lib/auth', () => ({
  getSessionOrRedirect: vi.fn().mockResolvedValue({ user: { id: 'admin-1', role: 'admin' } }),
  requireRole: vi.fn().mockReturnValue(true),
}));

const insertedJournalLines: Array<{
  debit: string | null;
  credit: string | null;
  accountId: string;
}> = [];
const mockEnsureOpenPeriod = vi.fn();
const mockReopenPeriod = vi.fn();
const mockChartUpdateSet = vi.fn().mockReturnValue({ where: vi.fn().mockResolvedValue({}) });

const mockDb = {
  select: vi.fn().mockImplementation(() => ({
    from: vi.fn().mockReturnValue({
      where: vi.fn().mockResolvedValue([
        { id: 'acc-1100', code: '1100', name: 'Accounts Receivable', type: 'asset' },
        { id: 'acc-4010', code: '4010', name: 'Sales Revenue', type: 'revenue' },
        { id: 'acc-2150', code: '2150', name: 'VAT Output Control', type: 'liability' },
      ]),
    }),
  })),
  insert: vi.fn().mockImplementation(() => ({
    values: vi.fn().mockImplementation((val: any) => {
      if (val && ('debit' in val || 'credit' in val)) {
        insertedJournalLines.push(val);
      }
      return Promise.resolve([]);
    }),
  })),
  update: vi.fn().mockImplementation(() => ({
    set: mockChartUpdateSet,
  })),
  transaction: vi.fn().mockImplementation(async (cb: any) => cb(mockDb)),
};

vi.mock('@pmg/db', () => ({
  getDb: () => mockDb,
  chartAccounts: { id: 'id', code: 'code', name: 'name' },
  expenseCategories: { name: 'name', chartAccountId: 'chart_account_id' },
  journalEntries: { id: 'id', period: 'period', status: 'status' },
  journalLines: { id: 'id', journalEntryId: 'journal_entry_id' },
  expenses: { id: 'id' },
  dividendPayouts: { id: 'id' },
  paymentAllocations: { id: 'id' },
  distributionSettings: { id: 'id' },
  accountingPeriods: { period: 'period', status: 'status' },
  divisions: { id: 'id', name: 'name' },
  deriveDivisionPrefix: () => 'PMG',
  ACCOUNT_RATES: { pmg_share: 0.25 },
  and: vi.fn(),
  eq: vi.fn(),
  inArray: vi.fn(),
  sql: vi.fn(),
  desc: vi.fn(),
  getNextAccountCode: vi.fn().mockResolvedValue('5999'),
  validateJournalLines: vi.fn().mockReturnValue({ valid: true }),
  getNextJournalEntryNumber: vi.fn().mockResolvedValue('JE-2026-0999'),
  ensureOpenPeriod: (...args: any[]) => mockEnsureOpenPeriod(...args),
  getCurrentOpenPeriod: vi.fn().mockResolvedValue({ period: '2026-12', status: 'open' }),
  getUnpostedExpensesReconciliation: vi.fn().mockResolvedValue([]),
  reopenPeriod: (...args: any[]) => mockReopenPeriod(...args),
  getTrialBalance: vi.fn().mockResolvedValue([]),
  upsertBankReconciliation: vi.fn(),
  isPeriodOpen: vi.fn().mockResolvedValue(true),
  closePeriod: vi.fn(),
  lockPeriod: vi.fn(),
  getSnapshotByPeriod: vi.fn().mockResolvedValue({ period: '2026-10' }),
  getFinancialSummaryForPeriod: vi.fn(),
  insertSnapshot: vi.fn(),
  deleteSnapshot: vi.fn(),
  getUncategorizedExpensesCount: vi.fn(),
  getDraftInvoicesCount: vi.fn(),
  getPeriodTotals: vi.fn(),
  getReconciliationForPeriod: vi.fn(),
}));

import { postInvoiceIssueJournalEntry, postPaymentJournalEntries } from '@/lib/accounting/posting';
import { updateChartAccount } from '@/actions/accounting/journals';
import { reopenMonth } from '@/actions/accounting/snapshots';

describe('Accounting Audit Regressions (P0 & P1)', () => {
  beforeEach(() => {
    insertedJournalLines.length = 0;
    mockEnsureOpenPeriod.mockReset();
    mockReopenPeriod.mockReset();
    mockChartUpdateSet.mockClear();
  });

  it('FIX-01: posts a balanced JE for a VAT-enabled invoice with a 10% document discount', async () => {
    mockEnsureOpenPeriod.mockResolvedValue({ period: '2026-12', status: 'open' });

    // Subtotal = 1000, 10% discount = 100 -> vatBase = 900, VAT 15% = 135, Total = 1035
    const res = await postInvoiceIssueJournalEntry({
      invoiceId: 'inv-vat-disc',
      amount: 1035,
      subtotal: 1000, // Even if a caller passes pre-discount subtotal, posting must stay balanced
      vatAmount: 135,
      vatEnabled: true,
      date: '2026-12-01',
      description: 'Invoice PMG-INV-001',
      divisionId: 'div-1',
    });

    expect(res.error).toBeUndefined();
    const totalDebits = insertedJournalLines.reduce((s, l) => s + Number(l.debit ?? 0), 0);
    const totalCredits = insertedJournalLines.reduce((s, l) => s + Number(l.credit ?? 0), 0);
    expect(totalDebits).toBe(1035);
    expect(totalCredits).toBe(1035);
  });

  it('FIX-05: rejects invoice posting into a closed period without auto-reopening it', async () => {
    mockEnsureOpenPeriod.mockResolvedValue({ period: '2026-10', status: 'closed' });

    const res = await postInvoiceIssueJournalEntry({
      invoiceId: 'inv-closed',
      amount: 500,
      date: '2026-10-15',
      divisionId: 'div-1',
    });

    expect(res.error).toContain('closed');
    expect(mockReopenPeriod).not.toHaveBeenCalled();
  });

  it('FIX-06: updateChartAccount preserves isActive and isPostingAccount when omitted from FormData', async () => {
    const fd = new FormData();
    fd.set('name', 'Renamed Bank Account');
    fd.set('description', 'Updated description');

    const res = await updateChartAccount('00000000-0000-4000-8000-000000000001', fd);
    expect(res.error).toBeUndefined();

    const setPayload = mockChartUpdateSet.mock.calls[0]?.[0];
    expect(setPayload).toBeDefined();
    expect(setPayload.name).toBe('Renamed Bank Account');
    expect('isActive' in setPayload).toBe(false);
    expect('isPostingAccount' in setPayload).toBe(false);
  });

  it('FIX-05 (Snapshots): reopenMonth fails closed when ADMIN_ACTION_PASSWORD is not configured', async () => {
    const prev = process.env.ADMIN_ACTION_PASSWORD;
    delete process.env.ADMIN_ACTION_PASSWORD;
    try {
      const res = await reopenMonth('2026-10', 'pmg@admin2026');
      expect(res.error).toContain('ADMIN_ACTION_PASSWORD');
    } finally {
      if (prev !== undefined) process.env.ADMIN_ACTION_PASSWORD = prev;
    }
  });

  it('TASK-1: postPaymentJournalEntries creates only 1 JE (Dr 1010 / Cr 1100) and no automatic 1010 -> 1020 PMG Share transfer', async () => {
    mockEnsureOpenPeriod.mockResolvedValue({ period: '2026-12', status: 'open' });
    mockDb.select.mockImplementationOnce(() => ({
      from: vi.fn().mockReturnValue({
        where: vi.fn().mockResolvedValue([
          { id: 'acc-1010', code: '1010', name: 'Business Cheque Account', type: 'asset' },
          { id: 'acc-1020', code: '1020', name: 'Savings Account', type: 'asset' },
          { id: 'acc-1100', code: '1100', name: 'Accounts Receivable', type: 'asset' },
        ]),
      }),
    }));

    const res = await postPaymentJournalEntries({
      incomeId: 'inc-pmg-sunset',
      amount: 5000,
      date: '2026-12-01',
      description: 'Payment for INV-001',
      divisionId: 'div-1',
    });

    expect(res.error).toBeUndefined();
    expect(res.entryIds).toHaveLength(1);
    expect(insertedJournalLines).toHaveLength(2);
    expect(insertedJournalLines[0]).toMatchObject({
      accountId: 'acc-1010',
      debit: '5000',
      credit: null,
    });
    expect(insertedJournalLines[1]).toMatchObject({
      accountId: 'acc-1100',
      debit: null,
      credit: '5000',
    });
    expect(insertedJournalLines.some((l) => l.accountId === 'acc-1020')).toBe(false);
  });
});
