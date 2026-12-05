import { describe, it, expect, vi, beforeEach } from 'vitest';

const { mockSelect } = vi.hoisted(() => ({ mockSelect: vi.fn() }));

vi.mock('../src/client', () => ({
  db: {
    select: mockSelect,
  },
}));

import { getReconciliationForPeriod } from '../src/queries/banking';

function mockReconciliationRows(rows: Array<{ accountCode: string; status: string }>) {
  mockSelect.mockReturnValue({
    from: vi.fn().mockReturnValue({
      where: vi.fn().mockResolvedValue(rows),
    }),
  });
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe('getReconciliationForPeriod', () => {
  it('treats a missing savings-account reconciliation as unreconciled', async () => {
    mockReconciliationRows([{ accountCode: '1010', status: 'reconciled' }]);

    const result = await getReconciliationForPeriod('2026-10');

    expect(result.chequeRecord).not.toBeNull();
    expect(result.savingsRecord).toBeNull();
    expect(result.isChequeReconciled).toBe(true);
    expect(result.isSavingsReconciled).toBe(false);
    expect(result.isFullyReconciled).toBe(false);
  });

  it('treats a missing cheque-account reconciliation as unreconciled', async () => {
    mockReconciliationRows([{ accountCode: '1020', status: 'reconciled' }]);

    const result = await getReconciliationForPeriod('2026-10');

    expect(result.isChequeReconciled).toBe(false);
    expect(result.isSavingsReconciled).toBe(true);
    expect(result.isFullyReconciled).toBe(false);
  });

  it('passes only when both cheque and savings accounts are reconciled', async () => {
    mockReconciliationRows([
      { accountCode: '1010', status: 'reconciled' },
      { accountCode: '1020', status: 'reconciled' },
    ]);

    const result = await getReconciliationForPeriod('2026-10');

    expect(result.isFullyReconciled).toBe(true);
  });

  it('treats a savings variance as unreconciled even when the cheque account is reconciled', async () => {
    mockReconciliationRows([
      { accountCode: '1010', status: 'reconciled' },
      { accountCode: '1020', status: 'variance' },
    ]);

    const result = await getReconciliationForPeriod('2026-10');

    expect(result.isChequeReconciled).toBe(true);
    expect(result.isSavingsReconciled).toBe(false);
    expect(result.isFullyReconciled).toBe(false);
  });

  it('does not require a tax reserve record for the close gate', async () => {
    mockReconciliationRows([
      { accountCode: '1010', status: 'reconciled' },
      { accountCode: '1020', status: 'reconciled' },
    ]);

    const result = await getReconciliationForPeriod('2026-10');

    expect(result.taxReserveRecord).toBeNull();
    expect(result.isFullyReconciled).toBe(true);
  });
});
