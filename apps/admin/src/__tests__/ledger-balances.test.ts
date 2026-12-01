import { describe, it, expect, beforeEach, vi } from 'vitest';

vi.mock('server-only', () => ({}));

vi.mock('@pmg/db', () => ({
  getTotalRevenue: vi.fn(),
  getTotalCashCollected: vi.fn(),
  getTotalExpenses: vi.fn(),
  getLedgerTotalByAllocation: vi.fn(),
}));

import {
  getTotalRevenue,
  getTotalCashCollected,
  getTotalExpenses,
  getLedgerTotalByAllocation,
} from '@pmg/db';
import { getLedgerBalances } from '@/lib/financial';

describe('getLedgerBalances', () => {
  beforeEach(() => {
    vi.resetAllMocks();
  });

  it('returns expected=0 for deprecated pmg_share while preserving historical spent balance', async () => {
    vi.mocked(getTotalRevenue).mockResolvedValue(100000);
    vi.mocked(getTotalCashCollected).mockResolvedValue(80000);
    vi.mocked(getTotalExpenses).mockResolvedValue(40000);

    vi.mocked(getLedgerTotalByAllocation).mockImplementation(async (type) => {
      if (type === 'pmg_share') return 3000;
      return 0;
    });

    const result = await getLedgerBalances();

    expect(result.pmg_share).toEqual({ expected: 0, spent: 3000, available: -3000 });
  });
});
