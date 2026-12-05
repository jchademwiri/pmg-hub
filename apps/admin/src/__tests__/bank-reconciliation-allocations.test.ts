/* eslint-disable @typescript-eslint/no-explicit-any */
import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('server-only', () => ({}));
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));

const { state, mockDb, mockGetTrialBalance, mockUpsertBankRecon, mockEnsureOpenPeriod } =
  vi.hoisted(() => {
    const state = {
      periodStatus: 'open' as 'open' | 'closed' | 'locked',
      bookBalance: 46006,
      accounts: [
        {
          id: 'acct-1010',
          code: '1010',
          name: 'Business Cheque Account',
          type: 'asset',
          isActive: true,
          isPostingAccount: true,
        },
        {
          id: 'acct-1250',
          code: '1250',
          name: "Director's Loan Account",
          type: 'asset',
          isActive: true,
          isPostingAccount: true,
        },
        {
          id: 'acct-5110',
          code: '5110',
          name: 'Bank Charges',
          type: 'expense',
          isActive: true,
          isPostingAccount: true,
        },
        {
          id: 'acct-5120',
          code: '5120',
          name: "Director's Remuneration",
          type: 'expense',
          isActive: true,
          isPostingAccount: true,
        },
        {
          id: 'acct-5160',
          code: '5160',
          name: 'Income Tax Expense',
          type: 'expense',
          isActive: true,
          isPostingAccount: true,
        },
      ],
      divisions: [{ id: 'div-pmg', name: 'Playhouse Media Group' }],
      expenseInserts: [] as any[],
      journalEntryInserts: [] as any[],
      journalLineInserts: [] as any[],
      reconUpserts: [] as any[],
      reconConflictUpdates: [] as any[],
      existingReconStatus: null as 'variance' | 'reconciled' | null,
      entrySeq: 0,
    };

    const mockGetTrialBalance = vi.fn(async () => [
      {
        accountCode: '1010',
        balance: state.bookBalance,
        totalDebits: state.bookBalance,
        totalCredits: 0,
      },
    ]);

    const mockUpsertBankRecon = vi.fn(async (data: any) => {
      if (data.rejectIfReconciled && state.existingReconStatus === 'reconciled') {
        throw new Error(
          `Reconciliation for ${data.accountCode} (${data.period}) is already finalized and cannot be overwritten by a draft.`,
        );
      }
      state.reconUpserts.push(data);
      return data;
    });

    const mockEnsureOpenPeriod = vi.fn(async (period: string) => ({
      period,
      status: state.periodStatus,
    }));

    const makeSelectChain = (isTx: boolean) => {
      let tableName = '';
      const chain: any = {
        from: vi.fn((tbl: any) => {
          tableName = String(tbl);
          return chain;
        }),
        innerJoin: vi.fn().mockReturnThis(),
        where: vi.fn().mockReturnThis(),
        orderBy: vi.fn().mockReturnThis(),
        for: vi.fn(async () => {
          if (tableName === 'accounting_periods_table') {
            return [{ status: state.periodStatus }];
          }
          if (tableName === 'chart_accounts_table') {
            return [{ id: 'acct-1010' }];
          }
          return [];
        }),
        then: (resolve: any, reject: any) => {
          let result: any[] = [];
          if (tableName === 'journal_lines_table') {
            result = [{ balance: state.bookBalance.toFixed(2) }];
          } else if (tableName === 'chart_accounts_table') {
            result = state.accounts;
          } else if (tableName === 'divisions_table') {
            result = state.divisions;
          }
          return Promise.resolve(result).then(resolve, reject);
        },
      };
      void isTx;
      return chain;
    };

    const makeTx = () => ({
      select: vi.fn(() => makeSelectChain(true)),
      insert: vi.fn((tbl: any) => ({
        values: vi.fn((vals: any) => {
          const t = String(tbl);
          if (t === 'expenses_table') {
            state.expenseInserts.push(vals);
            return Promise.resolve();
          }
          if (t === 'journal_entries_table') {
            state.journalEntryInserts.push(vals);
            return Promise.resolve();
          }
          if (t === 'journal_lines_table') {
            if (Array.isArray(vals)) state.journalLineInserts.push(...vals);
            else state.journalLineInserts.push(vals);
            return Promise.resolve();
          }
          if (t === 'bank_reconciliations_table') {
            return {
              onConflictDoUpdate: vi.fn(async (cfg: any) => {
                state.reconUpserts.push(vals);
                state.reconConflictUpdates.push(cfg);
              }),
            };
          }
          return Promise.resolve();
        }),
      })),
    });

    const mockDb = {
      select: vi.fn(() => makeSelectChain(false)),
      transaction: vi.fn(async (fn: any) => fn(makeTx())),
    };

    return { state, mockDb, mockGetTrialBalance, mockUpsertBankRecon, mockEnsureOpenPeriod };
  });

vi.mock('@pmg/db', () => ({
  getDb: vi.fn(() => mockDb),
  chartAccounts: Object.assign('chart_accounts_table', {
    id: 'chart_accounts.id',
    code: 'chart_accounts.code',
  }),
  expenseCategories: 'expense_categories_table',
  journalEntries: Object.assign('journal_entries_table', {
    id: 'journal_entries.id',
    status: 'journal_entries.status',
    entryDate: 'journal_entries.entry_date',
  }),
  journalLines: Object.assign('journal_lines_table', {
    journalEntryId: 'journal_lines.journal_entry_id',
    accountId: 'journal_lines.account_id',
    debit: 'journal_lines.debit',
    credit: 'journal_lines.credit',
  }),
  expenses: 'expenses_table',
  dividendPayouts: 'dividend_payouts_table',
  paymentAllocations: 'payment_allocations_table',
  distributionSettings: 'distribution_settings_table',
  accountingPeriods: Object.assign('accounting_periods_table', {
    period: 'accounting_periods.period',
    status: 'accounting_periods.status',
  }),
  bankReconciliations: Object.assign('bank_reconciliations_table', {
    period: 'bank_reconciliations.period',
    accountCode: 'bank_reconciliations.account_code',
  }),
  divisions: Object.assign('divisions_table', {
    id: 'divisions.id',
    name: 'divisions.name',
  }),
  deriveDivisionPrefix: () => 'PMG',
  ACCOUNT_RATES: { pmg_share: 0.25 },
  and: (...args: any[]) => ({ op: 'and', args }),
  asc: (col: any) => ({ op: 'asc', col }),
  eq: (a: any, b: any) => ({ op: 'eq', args: [a, b] }),
  inArray: (col: any, vals: any[]) => ({ op: 'inArray', args: [col, vals] }),
  sql: Object.assign(
    (strings: TemplateStringsArray, ...exprs: any[]) => ({ strings: Array.from(strings), exprs }),
    { raw: (s: string) => s },
  ),
  getNextJournalEntryNumber: vi.fn(
    async () => `JE-2026-${String(++state.entrySeq).padStart(4, '0')}`,
  ),
  ensureOpenPeriod: mockEnsureOpenPeriod,
  getCurrentOpenPeriod: vi.fn(),
  getUnpostedExpensesReconciliation: vi.fn(),
  getTrialBalance: mockGetTrialBalance,
  upsertBankReconciliation: mockUpsertBankRecon,
}));

vi.mock('@/lib/auth', () => ({
  getSessionOrRedirect: vi.fn(async () => ({ user: { id: 'admin-1', role: 'admin' } })),
}));

vi.mock('@/lib/roles', () => ({
  hasSessionRole: vi.fn(() => true),
}));

import { finalizeBankReconciliation, saveBankReconciliationDraft } from '@/actions/finance/banking';

describe('Split-Allocation Bank Reconciliation Actions', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    state.periodStatus = 'open';
    state.bookBalance = 46006;
    state.expenseInserts = [];
    state.journalEntryInserts = [];
    state.journalLineInserts = [];
    state.reconUpserts = [];
    state.reconConflictUpdates = [];
    state.existingReconStatus = null;
    state.entrySeq = 0;
  });

  it('saveBankReconciliationDraft persists variance status and draft lines without posting journals', async () => {
    const res = await saveBankReconciliationDraft({
      period: '2026-12',
      accountCode: '1010',
      statementDate: '2026-12-02',
      statementBalance: 25000,
      allocations: [
        {
          id: 'line-1',
          accountCode: '1250',
          amount: 20500,
          direction: 'outflow',
          description: 'Director personal drawings',
        },
      ],
      notes: 'Checking bank fee slip before finalizing',
    });

    expect(res).toEqual({
      status: 'variance',
      bookBalance: 46006,
      variance: -21006,
    });
    expect(state.journalEntryInserts).toHaveLength(0);
    expect(state.expenseInserts).toHaveLength(0);
    expect(state.reconUpserts).toHaveLength(1);
    expect(state.reconUpserts[0]).toMatchObject({
      period: '2026-12',
      accountCode: '1010',
      status: 'variance',
      variance: -21006,
    });
    expect(state.reconUpserts[0].draftAllocations).toHaveLength(1);
  });

  it('finalizeBankReconciliation rejects when remaining variance is non-zero', async () => {
    const res = await finalizeBankReconciliation({
      period: '2026-12',
      accountCode: '1010',
      statementDate: '2026-12-02',
      statementBalance: 25000,
      allocations: [
        {
          id: 'line-1',
          accountCode: '1250',
          amount: 20000,
          direction: 'outflow',
          description: 'Partial drawing only',
        },
      ],
    });

    expect(res.error).toContain('Remaining variance of R 1006.00');
    expect(state.journalEntryInserts).toHaveLength(0);
    expect(state.reconUpserts).toHaveLength(0);
  });

  it('finalizeBankReconciliation atomically posts split 1250 + 5110 entries, mirrors only 5110 to expenses, and clears drafts', async () => {
    const res = await finalizeBankReconciliation({
      period: '2026-12',
      accountCode: '1010',
      statementDate: '2026-12-02',
      statementBalance: 25000,
      allocations: [
        {
          id: 'line-1',
          accountCode: '1250',
          amount: 20500,
          direction: 'outflow',
          description: 'Owner personal drawings',
        },
        {
          id: 'line-2',
          accountCode: '5110',
          amount: 506,
          direction: 'outflow',
          description: 'FNB monthly & EFT fees',
        },
      ],
      notes: 'Statement balanced cleanly',
    });

    expect(res).toEqual({
      status: 'reconciled',
      entryCount: 2,
    });

    // Only 5110 creates an expense row; 1250 stays Balance Sheet only
    expect(state.expenseInserts).toHaveLength(1);
    expect(state.expenseInserts[0]).toMatchObject({
      category: 'Bank Charges',
      amount: '506.00',
      description: 'FNB monthly & EFT fees',
    });

    // 2 balanced journal entries (4 journal lines)
    expect(state.journalEntryInserts).toHaveLength(2);
    expect(state.journalEntryInserts[0].sourceModule).toBe('banking');
    expect(state.journalEntryInserts[1].sourceModule).toBe('expense');
    expect(state.journalLineInserts).toHaveLength(4);

    // Reconciliation saved as reconciled with zero variance and empty draftAllocations
    expect(state.reconUpserts).toHaveLength(1);
    expect(state.reconUpserts[0]).toMatchObject({
      period: '2026-12',
      accountCode: '1010',
      statementBalance: '25000.00',
      bookBalance: '25000.00',
      variance: '0.00',
      status: 'reconciled',
      draftAllocations: [],
    });
  });

  it('rejects self-allocation and closed accounting periods', async () => {
    const selfRes = await finalizeBankReconciliation({
      period: '2026-12',
      accountCode: '1010',
      statementDate: '2026-12-02',
      statementBalance: 25000,
      allocations: [
        {
          id: 'line-1',
          accountCode: '1010',
          amount: 21006,
          direction: 'outflow',
          description: 'Invalid self allocation',
        },
      ],
    });
    expect(selfRes.error).toContain('Cannot allocate 1010 against itself');

    state.periodStatus = 'closed';
    const closedRes = await finalizeBankReconciliation({
      period: '2026-12',
      accountCode: '1010',
      statementDate: '2026-12-02',
      statementBalance: 25000,
      allocations: [
        {
          id: 'line-1',
          accountCode: '1250',
          amount: 21006,
          direction: 'outflow',
          description: 'Attempt on closed period',
        },
      ],
    });
    expect(closedRes.error).toContain('closed');
    expect(state.journalEntryInserts).toHaveLength(0);
  });

  it('prevents overwriting finalized reconciliations with a draft and rejects mismatched period/date or sub-cent balances', async () => {
    state.existingReconStatus = 'reconciled';
    const finalizedConflict = await saveBankReconciliationDraft({
      period: '2026-12',
      accountCode: '1010',
      statementDate: '2026-12-02',
      statementBalance: 46006,
      allocations: [],
    });
    expect(finalizedConflict.error).toContain('already finalized');
    expect(state.reconUpserts).toHaveLength(0);

    state.existingReconStatus = null;
    const draftMismatch = await saveBankReconciliationDraft({
      period: '2026-11',
      accountCode: '1010',
      statementDate: '2026-12-02',
      statementBalance: 46006,
      allocations: [],
    });
    expect(draftMismatch.error).toContain('must match statement date period');

    const finalizeMismatch = await finalizeBankReconciliation({
      period: '2026-11',
      accountCode: '1010',
      statementDate: '2026-12-02',
      statementBalance: 46006,
      allocations: [],
    });
    expect(finalizeMismatch.error).toContain('must match statement date period');

    const subCent = await finalizeBankReconciliation({
      period: '2026-12',
      accountCode: '1010',
      statementDate: '2026-12-02',
      statementBalance: 2.675,
      allocations: [],
    });
    expect(subCent.error).toContain('at most 2 decimal places');
  });

  it('preserves existing adjustmentJournalId on conflict when finalizing with empty allocations', async () => {
    const res = await finalizeBankReconciliation({
      period: '2026-12',
      accountCode: '1010',
      statementDate: '2026-12-02',
      statementBalance: 46006,
      allocations: [],
    });

    expect(res).toEqual({ status: 'reconciled', entryCount: 0 });
    expect(state.reconUpserts).toHaveLength(1);
    expect(state.reconConflictUpdates).toHaveLength(1);
    expect(state.reconConflictUpdates[0]?.set).not.toHaveProperty('adjustmentJournalId');
  });

  it("mirrors 5120 allocations with the canonical 'Director Salary' category", async () => {
    const res = await finalizeBankReconciliation({
      period: '2026-12',
      accountCode: '1010',
      statementDate: '2026-12-02',
      statementBalance: 25000,
      allocations: [
        {
          id: 'line-1',
          accountCode: '5120',
          amount: 21006,
          direction: 'outflow',
          description: "Director's monthly remuneration",
          // A free-text category must never override the canonical one, otherwise
          // OpEx/division aggregates (which filter on 'Director Salary') count it.
          expenseCategory: 'Staff Costs',
        },
      ],
    });

    expect(res).toEqual({ status: 'reconciled', entryCount: 1 });
    expect(state.expenseInserts).toHaveLength(1);
    expect(state.expenseInserts[0]).toMatchObject({
      category: 'Director Salary',
      amount: '21006.00',
    });
    expect(state.journalEntryInserts[0].sourceModule).toBe('expense');
  });

  it('never mirrors non-cash 5160 allocations into the operational expenses table', async () => {
    const res = await finalizeBankReconciliation({
      period: '2026-12',
      accountCode: '1010',
      statementDate: '2026-12-02',
      statementBalance: 25000,
      allocations: [
        {
          id: 'line-1',
          accountCode: '5160',
          amount: 21006,
          direction: 'outflow',
          description: 'Provisional tax / IRP6 payment to SARS',
        },
      ],
    });

    expect(res).toEqual({ status: 'reconciled', entryCount: 1 });
    expect(state.expenseInserts).toHaveLength(0);
    expect(state.journalEntryInserts).toHaveLength(1);
    expect(state.journalEntryInserts[0].sourceModule).toBe('banking');
    expect(state.journalEntryInserts[0].sourceTable).toBeNull();
    // The GL legs still post: Dr 5160 / Cr 1010
    expect(state.journalLineInserts).toHaveLength(2);
  });
});
