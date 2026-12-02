import { describe, it, expect, vi, beforeEach } from 'vitest';

const { mockInsertedEntries, mockInsertedLines, mockSessionState } = vi.hoisted(() => ({
  mockInsertedEntries: [] as Record<string, unknown>[],
  mockInsertedLines: [] as Record<string, unknown>[],
  mockSessionState: {
    user: { id: 'user-1', name: 'Admin User', role: 'admin', isActive: true } as {
      id: string;
      name: string;
      role: string;
      isActive?: boolean;
      isInternal?: boolean;
    },
  },
}));

vi.mock('server-only', () => ({}));
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));

vi.mock('@/lib/auth', () => ({
  getSessionOrRedirect: vi.fn(async () => mockSessionState),
}));

vi.mock('@/lib/date-rules', () => ({
  isPeriodClosed: vi.fn().mockResolvedValue(false),
  getMinAllowedDate: vi.fn().mockResolvedValue('2026-03-01'),
  getMinDateErrorMessage: vi.fn(() => 'Period closed'),
}));

vi.mock('@pmg/db', () => {
  const chartRows = [
    { id: 'acc-1100', code: '1100', name: 'Accounts Receivable', type: 'asset' },
    { id: 'acc-4010', code: '4010', name: 'Sales Revenue', type: 'revenue' },
    { id: 'acc-2150', code: '2150', name: 'VAT Output Control', type: 'liability' },
  ];

  const journalEntriesRef = { _tbl: 'journal_entries' };
  const journalLinesRef = { _tbl: 'journal_lines' };

  const mockRunner: Record<string, any> = {
    select: vi.fn(() => ({
      from: vi.fn((tbl: any) => ({
        where: vi.fn(async () => {
          if (tbl === 'chart_accounts') return chartRows;
          if (tbl === 'divisions') return [{ name: 'Playhouse Media Group' }];
          return [];
        }),
      })),
    })),
    insert: vi.fn((tbl: any) => ({
      values: vi.fn(async (vals: Record<string, unknown>) => {
        if (tbl === journalEntriesRef) mockInsertedEntries.push(vals);
        if (tbl === journalLinesRef) mockInsertedLines.push(vals);
        return [vals];
      }),
    })),
    transaction: vi.fn(async (cb: (tx: any) => Promise<any>) => cb(mockRunner)),
  };

  return {
    getDb: vi.fn(() => mockRunner),
    chartAccounts: 'chart_accounts',
    divisions: 'divisions',
    expenseCategories: 'expense_categories',
    journalEntries: journalEntriesRef,
    journalLines: journalLinesRef,
    expenses: 'expenses',
    dividendPayouts: 'dividend_payouts',
    paymentAllocations: 'payment_allocations',
    distributionSettings: 'distribution_settings',
    invoices: 'invoices',
    quotations: 'quotations',
    billingLineItems: 'billing_line_items',
    income: 'income',
    clients: 'clients',
    divisionBillingSettings: 'division_billing_settings',
    creditApplications: 'credit_applications',
    and: vi.fn((...args: any[]) => args),
    eq: vi.fn((a: any, b: any) => [a, b]),
    inArray: vi.fn((a: any, b: any) => [a, b]),
    sql: Object.assign(
      vi.fn((...args: any[]) => args),
      { raw: vi.fn((s: string) => s) },
    ),
    deriveDivisionPrefix: vi.fn(() => 'PMG'),
    ACCOUNT_RATES: {},
    getNextJournalEntryNumber: vi.fn().mockResolvedValue('JE-2026-0001'),
    ensureOpenPeriod: vi.fn().mockResolvedValue({ period: '2026-06', status: 'open' }),
    getCurrentOpenPeriod: vi.fn().mockResolvedValue({ period: '2026-06', status: 'open' }),
    getUnpostedExpensesReconciliation: vi.fn(),
    getTrialBalance: vi.fn(),
    upsertBankReconciliation: vi.fn(),
    getInvoiceById: vi.fn(),
    addDays: vi.fn(),
    getNextDocumentNumber: vi.fn(),
  };
});

import { postInvoiceIssueJournalEntry } from '@/lib/accounting/posting';
import { markInvoicePaid } from '@/actions/billing/invoices';
import { canAccess, hasSessionRole } from '@/lib/roles';

describe('Audit Regression Guards', () => {
  beforeEach(() => {
    mockInsertedEntries.length = 0;
    mockInsertedLines.length = 0;
    mockSessionState.user = { id: 'user-1', name: 'Admin User', role: 'admin', isActive: true };
  });

  it('posts balanced Dr AR = Cr Revenue + Cr VAT Output when discount and 15% VAT are combined', async () => {
    // Subtotal after discount = R850.00, 15% VAT = R127.50, Total = R977.50
    const res = await postInvoiceIssueJournalEntry({
      invoiceId: 'inv-1',
      amount: 977.5,
      subtotal: 850,
      vatAmount: 127.5,
      vatEnabled: true,
      date: '2026-06-15',
      description: 'PMG-INV-00100',
      divisionId: 'div-pmg',
    });

    expect(res.error).toBeUndefined();
    expect(res.entryId).toBeDefined();
    expect(mockInsertedLines).toHaveLength(3);

    const totalDebit = mockInsertedLines.reduce((s, l) => s + Number(l.debit ?? 0), 0);
    const totalCredit = mockInsertedLines.reduce((s, l) => s + Number(l.credit ?? 0), 0);
    expect(totalDebit).toBe(977.5);
    expect(totalCredit).toBe(977.5);
    expect(mockInsertedLines[0]?.debit).toBe('977.50');
    expect(mockInsertedLines[1]?.credit).toBe('850.00');
    expect(mockInsertedLines[2]?.credit).toBe('127.50');
  });

  it('rejects invoice journal entries when VAT exceeds total amount without committing', async () => {
    const res = await postInvoiceIssueJournalEntry({
      invoiceId: 'inv-bad',
      amount: 100,
      vatAmount: 150,
      vatEnabled: true,
      date: '2026-06-15',
      description: 'PMG-INV-00101',
      divisionId: 'div-pmg',
    });

    expect(res.error).toContain('unbalanced');
    expect(mockInsertedLines).toHaveLength(0);
  });

  it('enforces RBAC strictly on roles and rejects viewer/inactive sessions on markInvoicePaid', async () => {
    expect(canAccess('super_admin', 'admin')).toBe(true);
    expect(canAccess('admin', 'admin')).toBe(true);
    expect(canAccess('viewer', 'admin')).toBe(false);
    expect(hasSessionRole({ user: { role: 'admin', isActive: false } }, 'admin')).toBe(false);
    expect(
      hasSessionRole(
        { user: { role: 'viewer', isActive: true, isInternal: true } as any },
        'admin',
      ),
    ).toBe(false);

    mockSessionState.user = { id: 'viewer-1', name: 'Viewer', role: 'viewer', isActive: true };
    const viewerRes = await markInvoicePaid('00000000-0000-4000-8000-000000000001');
    expect(viewerRes.error).toContain('Unauthorized');

    mockSessionState.user = {
      id: 'admin-inactive',
      name: 'Old Admin',
      role: 'admin',
      isActive: false,
    };
    const inactiveRes = await markInvoicePaid('00000000-0000-4000-8000-000000000001');
    expect(inactiveRes.error).toContain('Unauthorized');
  });
});
