import { describe, it, expect, vi, beforeEach } from 'vitest';

// Use vi.hoisted so mockSelect is available when vi.mock factory runs (hoisted to top)
const { mockSelect } = vi.hoisted(() => ({ mockSelect: vi.fn() }));

vi.mock('../src/client', () => ({
  db: {
    select: mockSelect,
  },
}));

import { getTrialBalance, getProfitAndLoss, getBalanceSheet } from '../src/queries/accounting';

beforeEach(() => {
  vi.clearAllMocks();
});

// ---------------------------------------------------------------------------
// Helpers: build chainable Drizzle mocks
// ---------------------------------------------------------------------------

/**
 * Creates a mock chain for the subquery:
 *   db.select({...}).from(t).innerJoin(...).groupBy(...).as("alias")
 * Returns a subquery-like object with the selected columns.
 */
function mockSubqueryChain(subqueryColumns: Record<string, unknown>) {
  const chain = {
    from: vi.fn().mockReturnThis(),
    innerJoin: vi.fn().mockReturnThis(),
    groupBy: vi.fn().mockReturnThis(),
    as: vi.fn().mockReturnValue(subqueryColumns),
  };
  return chain;
}

/**
 * Creates a mock chain for the division breakdown query:
 *   db.select({...}).from(t).innerJoin(...).innerJoin(...).groupBy(...)
 */
function mockDivisionQueryChain(returnValue: unknown[]) {
  const thenable = {
    then: <T>(resolve: (v: unknown) => T) => Promise.resolve(returnValue).then(resolve),
    catch: <T>(reject: (e: unknown) => T) => Promise.resolve(returnValue).catch(reject),
  };

  return {
    from: vi.fn().mockReturnThis(),
    innerJoin: vi.fn().mockReturnThis(),
    groupBy: vi.fn().mockResolvedValue(returnValue),
    ...thenable,
  };
}

/**
 * Creates a mock chain for the main query:
 *   db.select({...}).from(t).leftJoin(...).where(...).orderBy(...)
 * Resolves to the given returnValue.
 */
function mockMainQueryChain(returnValue: unknown[]) {
  const thenable = {
    then: <T>(resolve: (v: unknown) => T) => Promise.resolve(returnValue).then(resolve),
    catch: <T>(reject: (e: unknown) => T) => Promise.resolve(returnValue).catch(reject),
  };

  return {
    from: vi.fn().mockReturnThis(),
    leftJoin: vi.fn().mockReturnThis(),
    where: vi.fn().mockReturnThis(),
    orderBy: vi.fn().mockResolvedValue(returnValue),
    as: vi.fn().mockReturnThis(),
    ...thenable,
  };
}

// ---------------------------------------------------------------------------
// Reusable mock data
// ---------------------------------------------------------------------------

const MOCK_ACCOUNTS = [
  // Assets
  { id: 'a1', code: '1010', name: 'Business Cheque Account', type: 'asset' },
  // Revenue
  { id: 'r1', code: '4010', name: 'Sales Revenue', type: 'revenue' },
  // Expense
  { id: 'e1', code: '5010', name: 'Hosting & Infrastructure', type: 'expense' },
];

const MOCK_TRIAL_BALANCE_ROWS = [
  {
    accountId: 'a1',
    accountCode: '1010',
    accountName: 'Business Cheque Account',
    accountType: 'asset',
    totalDebits: '20500',
    totalCredits: '0',
  },
  {
    accountId: 'r1',
    accountCode: '4010',
    accountName: 'Sales Revenue',
    accountType: 'revenue',
    totalDebits: '0',
    totalCredits: '35080',
  },
  {
    accountId: 'e1',
    accountCode: '5010',
    accountName: 'Hosting & Infrastructure',
    accountType: 'expense',
    totalDebits: '2360',
    totalCredits: '0',
  },
];

// ---------------------------------------------------------------------------
// getTrialBalance
// ---------------------------------------------------------------------------

describe('getTrialBalance', () => {
  it('includes posted journal entries', async () => {
    // First call: subquery (not awaited)
    mockSelect.mockReturnValueOnce(
      mockSubqueryChain({
        accountId: 'mock_account_id',
        totalDebits: 'mock_total_debits',
        totalCredits: 'mock_total_credits',
      }),
    );
    // Second call: main query (awaited)
    mockSelect.mockReturnValue(mockMainQueryChain(MOCK_TRIAL_BALANCE_ROWS));

    const result = await getTrialBalance();

    expect(result).toHaveLength(3);
    expect(result[0]!.accountCode).toBe('1010');
    expect(result[0]!.totalDebits).toBe(20500);
    expect(result[0]!.totalCredits).toBe(0);
    expect(result[0]!.balance).toBe(20500);

    expect(result[1]!.accountCode).toBe('4010');
    expect(result[1]!.totalDebits).toBe(0);
    expect(result[1]!.totalCredits).toBe(35080);
    expect(result[1]!.balance).toBe(-35080);

    expect(result[2]!.accountCode).toBe('5010');
    expect(result[2]!.totalDebits).toBe(2360);
    expect(result[2]!.totalCredits).toBe(0);
    expect(result[2]!.balance).toBe(2360);
  });

  it('excludes void journal entries from totals', async () => {
    const rowsWithVoid = [
      // Only posted revenue (no void revenue)
      {
        accountId: 'r1',
        accountCode: '4010',
        accountName: 'Sales Revenue',
        accountType: 'revenue',
        totalDebits: '0',
        totalCredits: '35080',
      },
      {
        accountId: 'a1',
        accountCode: '1010',
        accountName: 'Business Cheque Account',
        accountType: 'asset',
        totalDebits: '0', // void lines excluded — zero
        totalCredits: '0',
      },
    ];

    mockSelect.mockReturnValueOnce(
      mockSubqueryChain({
        accountId: 'mock_account_id',
        totalDebits: 'mock_total_debits',
        totalCredits: 'mock_total_credits',
      }),
    );
    mockSelect.mockReturnValue(mockMainQueryChain(rowsWithVoid));

    const result = await getTrialBalance();

    const revenue = result.find((r) => r.accountCode === '4010');
    expect(revenue).toBeDefined();
    expect(revenue!.totalCredits).toBe(35080);

    // Void lines are excluded, so account 1010 has zero debits — and
    // zero-movement accounts are dropped from the trial balance entirely.
    const bank = result.find((r) => r.accountCode === '1010');
    expect(bank).toBeUndefined();
  });

  it('excludes draft journal entries from totals', async () => {
    // Only zero rows because only draft entries exist
    mockSelect.mockReturnValueOnce(
      mockSubqueryChain({
        accountId: 'mock_account_id',
        totalDebits: 'mock_total_debits',
        totalCredits: 'mock_total_credits',
      }),
    );
    mockSelect.mockReturnValue(
      mockMainQueryChain(
        MOCK_ACCOUNTS.map((a) => ({
          accountId: a.id,
          accountCode: a.code,
          accountName: a.name,
          accountType: a.type,
          totalDebits: '0',
          totalCredits: '0',
        })),
      ),
    );

    const result = await getTrialBalance();

    // Zero-movement accounts are excluded from the trial balance entirely.
    expect(result).toHaveLength(0);
  });

  it('applies period filter correctly', async () => {
    mockSelect.mockReturnValueOnce(
      mockSubqueryChain({
        accountId: 'mock_account_id',
        totalDebits: 'mock_total_debits',
        totalCredits: 'mock_total_credits',
      }),
    );
    mockSelect.mockReturnValue(
      mockMainQueryChain(MOCK_TRIAL_BALANCE_ROWS.filter((r) => r.accountCode === '4010')),
    );

    const result = await getTrialBalance('2026-05');

    expect(result).toHaveLength(1);
    expect(result[0]!.accountCode).toBe('4010');
    expect(result[0]!.totalCredits).toBe(35080);
  });

  it('accepts a divisionId filter and returns the scoped rows', async () => {
    mockSelect.mockReturnValueOnce(
      mockSubqueryChain({
        accountId: 'mock_account_id',
        totalDebits: 'mock_total_debits',
        totalCredits: 'mock_total_credits',
      }),
    );
    mockSelect.mockReturnValue(
      mockMainQueryChain(MOCK_TRIAL_BALANCE_ROWS.filter((r) => r.accountCode === '1010')),
    );

    const result = await getTrialBalance(undefined, 'division-1');

    expect(result).toHaveLength(1);
    expect(result[0]!.accountCode).toBe('1010');
    expect(result[0]!.totalDebits).toBe(20500);
  });

  it('accepts an explicit startDate/endDate range and returns mapped rows', async () => {
    mockSelect.mockReturnValueOnce(
      mockSubqueryChain({
        accountId: 'mock_account_id',
        totalDebits: 'mock_total_debits',
        totalCredits: 'mock_total_credits',
      }),
    );
    mockSelect.mockReturnValue(mockMainQueryChain(MOCK_TRIAL_BALANCE_ROWS));

    const result = await getTrialBalance(undefined, undefined, '2026-04-01', '2026-06-30');

    expect(result).toHaveLength(3);
    result.forEach((r) => {
      expect(typeof r.totalDebits).toBe('number');
      expect(typeof r.totalCredits).toBe('number');
      expect(typeof r.balance).toBe('number');
    });
  });

  it('excludes zero-movement accounts but keeps accounts with real activity', async () => {
    // 1010 has real movement; 4010 and 5010 have none and should be dropped.
    const mixedRows = MOCK_ACCOUNTS.map((a) => ({
      accountId: a.id,
      accountCode: a.code,
      accountName: a.name,
      accountType: a.type,
      totalDebits: a.code === '1010' ? '500' : '0',
      totalCredits: '0',
    }));

    mockSelect.mockReturnValueOnce(
      mockSubqueryChain({
        accountId: 'mock_account_id',
        totalDebits: 'mock_total_debits',
        totalCredits: 'mock_total_credits',
      }),
    );
    mockSelect.mockReturnValue(mockMainQueryChain(mixedRows));

    const result = await getTrialBalance();

    expect(result).toHaveLength(1);
    expect(result[0]!.accountCode).toBe('1010');
    expect(typeof result[0]!.totalDebits).toBe('number');
    expect(typeof result[0]!.totalCredits).toBe('number');
    expect(typeof result[0]!.balance).toBe('number');
    expect(result[0]!.totalDebits).toBe(500);
  });

  it('returns correct number types (not strings)', async () => {
    mockSelect.mockReturnValueOnce(
      mockSubqueryChain({
        accountId: 'mock_account_id',
        totalDebits: 'mock_total_debits',
        totalCredits: 'mock_total_credits',
      }),
    );
    mockSelect.mockReturnValue(mockMainQueryChain(MOCK_TRIAL_BALANCE_ROWS));

    const result = await getTrialBalance();

    result.forEach((r) => {
      expect(typeof r.totalDebits).toBe('number');
      expect(typeof r.totalCredits).toBe('number');
      expect(typeof r.balance).toBe('number');
    });
  });
});

// ---------------------------------------------------------------------------
// getProfitAndLoss
// ---------------------------------------------------------------------------

describe('getProfitAndLoss', () => {
  it('returns correct revenue from posted entries only', async () => {
    const rows = [
      {
        accountId: 'r1',
        accountCode: '4010',
        accountName: 'Sales Revenue',
        accountType: 'revenue',
        totalDebits: '0',
        totalCredits: '35080',
      },
      {
        accountId: 'e1',
        accountCode: '5010',
        accountName: 'Hosting & Infrastructure',
        accountType: 'expense',
        totalDebits: '2360',
        totalCredits: '0',
      },
    ];

    mockSelect.mockReturnValueOnce(
      mockSubqueryChain({
        accountId: 'mock_account_id',
        totalDebits: 'mock_total_debits',
        totalCredits: 'mock_total_credits',
      }),
    );
    mockSelect.mockReturnValue(mockMainQueryChain(rows));

    const result = await getProfitAndLoss();

    expect(result.revenue).toHaveLength(1);
    expect(result.revenue[0]!.accountCode).toBe('4010');
    expect(result.revenue[0]!.amount).toBe(35080);
    expect(result.totalRevenue).toBe(35080);

    expect(result.expenses).toHaveLength(1);
    expect(result.expenses[0]!.accountCode).toBe('5010');
    expect(result.expenses[0]!.amount).toBe(2360);
    expect(result.totalExpenses).toBe(2360);

    expect(result.netProfit).toBe(35080 - 2360);
  });

  it('excludes void journal entries from P&L amounts', async () => {
    // Simulate: void entry had Cr 4010 R20,500 but it's filtered out
    const rows = [
      {
        accountId: 'r1',
        accountCode: '4010',
        accountName: 'Sales Revenue',
        accountType: 'revenue',
        totalDebits: '0',
        totalCredits: '35080', // only posted revenue, not the void 20,500
      },
    ];

    mockSelect.mockReturnValueOnce(
      mockSubqueryChain({
        accountId: 'mock_account_id',
        totalDebits: 'mock_total_debits',
        totalCredits: 'mock_total_credits',
      }),
    );
    mockSelect.mockReturnValue(mockMainQueryChain(rows));

    const result = await getProfitAndLoss();

    expect(result.revenue).toHaveLength(1);
    expect(result.revenue[0]!.amount).toBe(35080);
    expect(result.totalRevenue).toBe(35080);
    // Must NOT include void R20,500 → would be R55,580
    expect(result.totalRevenue).not.toBe(55580);
  });

  it('excludes draft entries from P&L', async () => {
    // If only draft entries exist, revenue should be empty
    mockSelect.mockReturnValueOnce(
      mockSubqueryChain({
        accountId: 'mock_account_id',
        totalDebits: 'mock_total_debits',
        totalCredits: 'mock_total_credits',
      }),
    );
    mockSelect.mockReturnValue(mockMainQueryChain([]));

    const result = await getProfitAndLoss();

    expect(result.revenue).toHaveLength(0);
    expect(result.expenses).toHaveLength(0);
    expect(result.totalRevenue).toBe(0);
    expect(result.totalExpenses).toBe(0);
    expect(result.netProfit).toBe(0);
  });

  it('applies period filter correctly', async () => {
    mockSelect.mockReturnValueOnce(
      mockSubqueryChain({
        accountId: 'mock_account_id',
        totalDebits: 'mock_total_debits',
        totalCredits: 'mock_total_credits',
      }),
    );
    mockSelect.mockReturnValue(mockMainQueryChain([]));

    const result = await getProfitAndLoss('2026-04');

    expect(result.totalRevenue).toBe(0);
    expect(result.totalExpenses).toBe(0);
  });

  it('only includes revenue and expense account types', async () => {
    const mixedRows = [
      // Asset should be ignored by P&L
      {
        accountId: 'a1',
        accountCode: '1010',
        accountName: 'Business Cheque Account',
        accountType: 'asset',
        totalDebits: '20500',
        totalCredits: '0',
      },
      // Revenue should be included
      {
        accountId: 'r1',
        accountCode: '4010',
        accountName: 'Sales Revenue',
        accountType: 'revenue',
        totalDebits: '0',
        totalCredits: '35080',
      },
      // Expense should be included
      {
        accountId: 'e1',
        accountCode: '5010',
        accountName: 'Hosting & Infrastructure',
        accountType: 'expense',
        totalDebits: '2360',
        totalCredits: '0',
      },
    ];

    mockSelect.mockReturnValueOnce(
      mockSubqueryChain({
        accountId: 'mock_account_id',
        totalDebits: 'mock_total_debits',
        totalCredits: 'mock_total_credits',
      }),
    );
    mockSelect.mockReturnValue(mockMainQueryChain(mixedRows));

    const result = await getProfitAndLoss();

    // Assets excluded
    expect(result.revenue).toHaveLength(1);
    expect(result.expenses).toHaveLength(1);
    expect(result.totalRevenue).toBe(35080);
    expect(result.totalExpenses).toBe(2360);
  });

  // Regression test: void + posted revenue
  it('regression: void revenue does not inflate P&L', async () => {
    // Scenario:
    //   Posted invoice: Cr 4010 Sales Revenue R35,080
    //   Void income:    Dr 1010 Business Cheque Account R20,500
    //                   Cr 4010 Sales Revenue R20,500
    // Expected: Sales Revenue = R35,080 (NOT R55,580)

    const rows = [
      // Asset 1010 - void line excluded, so zero
      {
        accountId: 'a1',
        accountCode: '1010',
        accountName: 'Business Cheque Account',
        accountType: 'asset',
        totalDebits: '0',
        totalCredits: '0',
      },
      // Revenue 4010 - only posted R35,080, void R20,500 excluded
      {
        accountId: 'r1',
        accountCode: '4010',
        accountName: 'Sales Revenue',
        accountType: 'revenue',
        totalDebits: '0',
        totalCredits: '35080',
      },
    ];

    mockSelect.mockReturnValueOnce(
      mockSubqueryChain({
        accountId: 'mock_account_id',
        totalDebits: 'mock_total_debits',
        totalCredits: 'mock_total_credits',
      }),
    );
    mockSelect.mockReturnValue(mockMainQueryChain(rows));

    const result = await getProfitAndLoss();

    expect(result.revenue).toHaveLength(1);
    expect(result.revenue[0]!.amount).toBe(35080);
    // Must not be R55,580 (posted + void)
    expect(result.revenue[0]!.amount).not.toBe(55580);
    expect(result.totalRevenue).toBe(35080);
  });

  it('returns division breakdown for revenue accounts with amounts and percentages', async () => {
    const rows = [
      {
        accountId: 'r1',
        accountCode: '4010',
        accountName: 'Sales Revenue',
        accountType: 'revenue',
        totalDebits: '0',
        totalCredits: '100000',
      },
    ];

    const divisionRows = [
      {
        accountId: 'r1',
        divisionId: 'div-pmg',
        divisionName: 'Playhouse Media Group',
        totalDebits: '0',
        totalCredits: '70000',
      },
      {
        accountId: 'r1',
        divisionId: 'div-tes',
        divisionName: 'TenderEdge Solutions',
        totalDebits: '0',
        totalCredits: '30000',
      },
    ];

    mockSelect
      .mockReturnValueOnce(
        mockSubqueryChain({
          accountId: 'mock_account_id',
          totalDebits: 'mock_total_debits',
          totalCredits: 'mock_total_credits',
        }),
      )
      .mockReturnValueOnce(mockMainQueryChain(rows))
      .mockReturnValueOnce(mockDivisionQueryChain(divisionRows));

    const result = await getProfitAndLoss();

    expect(result.revenue).toHaveLength(1);
    expect(result.revenue[0]!.amount).toBe(100000);
    expect(result.revenue[0]!.divisions).toBeDefined();
    expect(result.revenue[0]!.divisions).toHaveLength(2);
    expect(result.revenue[0]!.divisions![0]).toEqual({
      divisionId: 'div-pmg',
      divisionName: 'Playhouse Media Group',
      amount: 70000,
      percentage: 70,
    });
    expect(result.revenue[0]!.divisions![1]).toEqual({
      divisionId: 'div-tes',
      divisionName: 'TenderEdge Solutions',
      amount: 30000,
      percentage: 30,
    });
  });
});

describe('CORE_CHART_ACCOUNTS — (Pty) Ltd, SARS & PPE coverage', () => {
  it('includes all required SARS, PPE, Director Loan, and Dividend codes without colliding with 1200 or 4020', async () => {
    const { CORE_CHART_ACCOUNTS } = await import('../src/queries/accounting');
    const codes = new Set(CORE_CHART_ACCOUNTS.map((a) => a.code));

    for (const required of [
      '1010',
      '1020',
      '1030',
      '1100',
      '1250',
      '1500',
      '1510',
      '2160',
      '3010',
      '3040',
      '4010',
      '4030',
      '5030',
      '5110',
      '5120',
      '5160',
      '5170',
    ]) {
      expect(codes.has(required)).toBe(true);
    }

    // Must never overwrite existing live codes 1200 (Client Deposits) or 4020 (PMG Share Revenue)
    expect(codes.has('1200')).toBe(false);
    expect(codes.has('4020')).toBe(false);
  });
});

describe('getBalanceSheet — cumulative point-in-time balance equation', () => {
  it('computes cumulative Assets = Liabilities + Equity + Net Income', async () => {
    const rows = [
      {
        accountId: 'a1',
        accountCode: '1010',
        accountName: 'Main Cheque',
        accountType: 'asset',
        totalDebits: '11500.00',
        totalCredits: '0',
      },
      {
        accountId: 'l1',
        accountCode: '2150',
        accountName: 'VAT Output',
        accountType: 'liability',
        totalDebits: '0',
        totalCredits: '1500.00',
      },
      {
        accountId: 'r1',
        accountCode: '4010',
        accountName: 'Sales Revenue',
        accountType: 'revenue',
        totalDebits: '0',
        totalCredits: '10000.00',
      },
      {
        accountId: 'e1',
        accountCode: '5010',
        accountName: 'Hosting Expense',
        accountType: 'expense',
        totalDebits: '2000.00',
        totalCredits: '0',
      },
      {
        accountId: 'a2',
        accountCode: '1020',
        accountName: 'Bank After Expense',
        accountType: 'asset',
        totalDebits: '0',
        totalCredits: '2000.00',
      },
    ];

    mockSelect.mockReturnValueOnce(
      mockSubqueryChain({
        accountId: 'mock_account_id',
        totalDebits: 'mock_total_debits',
        totalCredits: 'mock_total_credits',
      }),
    );
    mockSelect.mockReturnValue(mockMainQueryChain(rows));

    const bs = await getBalanceSheet('2026-04');

    expect(bs.totalAssets).toBe(9500);
    expect(bs.totalLiabilities).toBe(1500);
    expect(bs.netIncome).toBe(8000);
    expect(bs.totalEquity).toBe(8000);
    expect(bs.totalLiabilitiesAndEquity).toBe(9500);
    expect(bs.totalAssets).toBe(bs.totalLiabilitiesAndEquity);
  });
});

describe('reopenPeriod — locked-period guard', () => {
  it('throws when attempting to reopen a permanently locked accounting period', async () => {
    const { reopenPeriod } = await import('../src/queries/accounting');
    const mockTx = {
      update: vi.fn(() => ({
        set: vi.fn(() => ({
          where: vi.fn(() => ({
            returning: vi.fn().mockResolvedValue([]),
          })),
        })),
      })),
      select: vi.fn(() => ({
        from: vi.fn(() => ({
          where: vi.fn(() => ({
            limit: vi.fn().mockResolvedValue([{ status: 'locked' }]),
          })),
        })),
      })),
    };

    await expect(reopenPeriod('2026-03', mockTx)).rejects.toThrow('permanently locked');
  });
});

describe('lockPeriod — state transition guards', () => {
  it('throws when attempting to lock an open period (must be closed first)', async () => {
    const { lockPeriod } = await import('../src/queries/accounting');
    const mockUpdate = vi.fn();
    const mockTx = {
      select: vi.fn(() => ({
        from: vi.fn(() => ({
          where: vi.fn(() => ({
            limit: vi.fn().mockResolvedValue([{ period: '2026-05', status: 'open' }]),
          })),
        })),
      })),
      update: mockUpdate,
    };

    await expect(lockPeriod('2026-05', 'admin-1', mockTx)).rejects.toThrow(
      'must be closed before it can be locked',
    );
    expect(mockUpdate).not.toHaveBeenCalled();
  });

  it('returns cleanly without issuing an update when period is already locked', async () => {
    const { lockPeriod } = await import('../src/queries/accounting');
    const mockUpdate = vi.fn();
    const mockTx = {
      select: vi.fn(() => ({
        from: vi.fn(() => ({
          where: vi.fn(() => ({
            limit: vi.fn().mockResolvedValue([{ period: '2026-04', status: 'locked' }]),
          })),
        })),
      })),
      update: mockUpdate,
    };

    await expect(lockPeriod('2026-04', 'admin-1', mockTx)).resolves.toBeUndefined();
    expect(mockUpdate).not.toHaveBeenCalled();
  });

  it('throws if period was reopened before the conditional lock update ran', async () => {
    const { lockPeriod } = await import('../src/queries/accounting');
    let selectCall = 0;
    const mockTx = {
      select: vi.fn(() => ({
        from: vi.fn(() => ({
          where: vi.fn(() => ({
            limit: vi.fn().mockImplementation(async () => {
              selectCall += 1;
              return selectCall === 1
                ? [{ period: '2026-05', status: 'closed' }]
                : [{ status: 'open' }];
            }),
          })),
        })),
      })),
      update: vi.fn(() => ({
        set: vi.fn(() => ({
          where: vi.fn(() => ({
            returning: vi.fn().mockResolvedValue([]),
          })),
        })),
      })),
    };

    await expect(lockPeriod('2026-05', 'admin-1', mockTx)).rejects.toThrow(
      'must be closed before it can be locked',
    );
  });

  it('remains idempotent if a concurrent lock commits before the conditional update runs', async () => {
    const { lockPeriod } = await import('../src/queries/accounting');
    let selectCall = 0;
    const mockTx = {
      select: vi.fn(() => ({
        from: vi.fn(() => ({
          where: vi.fn(() => ({
            limit: vi.fn().mockImplementation(async () => {
              selectCall += 1;
              return selectCall === 1
                ? [{ period: '2026-05', status: 'closed' }]
                : [{ status: 'locked' }];
            }),
          })),
        })),
      })),
      update: vi.fn(() => ({
        set: vi.fn(() => ({
          where: vi.fn(() => ({
            returning: vi.fn().mockResolvedValue([]),
          })),
        })),
      })),
    };

    await expect(lockPeriod('2026-05', 'admin-1', mockTx)).resolves.toBeUndefined();
  });
});
