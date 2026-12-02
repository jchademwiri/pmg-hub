import { describe, it, expect, vi, beforeEach } from 'vitest';

const mockGetSnapshotByPeriod = vi.fn();
const mockGetPeriodRecord = vi.fn();
const mockGetSASTParts = vi.fn();

vi.mock('@pmg/db', () => ({
  getSnapshotByPeriod: (...args: unknown[]) => mockGetSnapshotByPeriod(...args),
  getPeriodRecord: (...args: unknown[]) => mockGetPeriodRecord(...args),
}));

vi.mock('@/lib/format', () => ({
  getSASTParts: () => mockGetSASTParts(),
  fmtMonthYear: (d: string) => d.slice(0, 7),
}));

import { getMinAllowedDate, isPeriodClosed } from '@/lib/date-rules';

describe('date-rules accounting period checks', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    // 2026-12-03 SAST (month is 0-indexed: 11 = December)
    mockGetSASTParts.mockReturnValue({ year: 2026, month: 11, day: 3 });
    mockGetSnapshotByPeriod.mockResolvedValue(null);
    mockGetPeriodRecord.mockResolvedValue(null);
  });

  it('isPeriodClosed returns true for the current month when getPeriodRecord status is closed or locked without a snapshot', async () => {
    mockGetPeriodRecord.mockResolvedValueOnce({
      status: 'closed',
      closedAt: new Date(),
      lockedAt: null,
    });
    expect(await isPeriodClosed('2026-12-01')).toBe(true);

    mockGetPeriodRecord.mockResolvedValueOnce({
      status: 'locked',
      closedAt: new Date(),
      lockedAt: new Date(),
    });
    expect(await isPeriodClosed('2026-12-15')).toBe(true);

    mockGetPeriodRecord.mockResolvedValueOnce({
      status: 'open',
      closedAt: null,
      lockedAt: null,
    });
    expect(await isPeriodClosed('2026-12-02')).toBe(false);
  });

  it('getMinAllowedDate returns current month start when previous period record is locked', async () => {
    mockGetSnapshotByPeriod.mockResolvedValueOnce(null);
    mockGetPeriodRecord.mockResolvedValueOnce({
      status: 'locked',
      closedAt: new Date(),
      lockedAt: new Date(),
    });

    expect(await getMinAllowedDate()).toBe('2026-12-01');
  });
});
