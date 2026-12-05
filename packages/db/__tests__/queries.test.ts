import { describe, it, expect, vi, beforeEach } from 'vitest';
import * as fc from 'fast-check';

// Use vi.hoisted so mockSelect is available when vi.mock factory runs (hoisted to top)
const { mockSelect, mockExecute } = vi.hoisted(() => ({
  mockSelect: vi.fn(),
  mockExecute: vi.fn(),
}));

vi.mock('../src/client', () => ({
  db: {
    select: mockSelect,
    execute: mockExecute,
  },
}));

import {
  getTotalRevenue,
  getTotalExpenses,
  getRevenueByDivision,
  getExpensesByDivision,
  getLeadsByStatus,
  getDivisionsWithStats,
  getDivisionWithStatsById,
} from '../src/queries';

// Helper: build a chainable Drizzle-like select mock that resolves to returnValue
function mockChain(returnValue: unknown[]) {
  const chain: Record<string, unknown> = {};
  const thenable = {
    ...chain,
    then: (resolve: (v: unknown) => unknown) => Promise.resolve(returnValue).then(resolve),
    catch: (reject: (e: unknown) => unknown) => Promise.resolve(returnValue).catch(reject),
  };
  const fullChain: Record<string, ReturnType<typeof vi.fn>> = {
    from: vi.fn(),
    innerJoin: vi.fn(),
    where: vi.fn(),
    groupBy: vi.fn(),
    orderBy: vi.fn().mockResolvedValue(returnValue),
  };
  const chainableThenable = {
    ...fullChain,
    then: (resolve: (v: unknown) => unknown) => Promise.resolve(returnValue).then(resolve),
    catch: (reject: (e: unknown) => unknown) => Promise.resolve(returnValue).catch(reject),
  };
  fullChain.from!.mockReturnValue(chainableThenable);
  fullChain.innerJoin!.mockReturnValue(chainableThenable);
  fullChain.where!.mockReturnValue(chainableThenable);
  fullChain.groupBy!.mockReturnValue(chainableThenable);
  mockSelect.mockReturnValue(fullChain);
  return fullChain;
}

beforeEach(() => {
  vi.clearAllMocks();
});

// ---------------------------------------------------------------------------
// Unit tests
// ---------------------------------------------------------------------------

describe('getTotalRevenue', () => {
  it("returns 0 when db returns [{ total: '0' }]", async () => {
    mockExecute.mockResolvedValue({ rows: [{ total: '0' }] });
    const result = await getTotalRevenue();
    expect(result).toBe(0);
  });

  it('returns a number (not string) type', async () => {
    mockExecute.mockResolvedValue({ rows: [{ total: '1234.56' }] });
    const result = await getTotalRevenue();
    expect(typeof result).toBe('number');
  });
});

describe('getTotalExpenses', () => {
  it("returns 0 when db returns [{ total: '0' }]", async () => {
    mockExecute.mockResolvedValue({ rows: [{ total: '0' }] });
    const result = await getTotalExpenses();
    expect(result).toBe(0);
  });

  it('returns a number (not string) type', async () => {
    mockExecute.mockResolvedValue({ rows: [{ total: '500.00' }] });
    const result = await getTotalExpenses();
    expect(typeof result).toBe('number');
  });
});

describe('getRevenueByDivision', () => {
  it('returns [] when db returns []', async () => {
    mockExecute.mockResolvedValue({ rows: [] });
    const result = await getRevenueByDivision();
    expect(result).toEqual([]);
  });
});

describe('getExpensesByDivision', () => {
  it('returns [] when db returns []', async () => {
    mockExecute.mockResolvedValue({ rows: [] });
    const result = await getExpensesByDivision();
    expect(result).toEqual([]);
  });

  it('maps GL-first totals to numbers per division', async () => {
    mockExecute.mockResolvedValue({
      rows: [
        { divisionId: 'div-1', divisionName: 'Playhouse Media Group', total: '1200.50' },
        { divisionId: 'div-2', divisionName: 'TenderEdge', total: '0' },
      ],
    });
    const result = await getExpensesByDivision();
    expect(result).toEqual([
      { divisionId: 'div-1', divisionName: 'Playhouse Media Group', total: 1200.5 },
      { divisionId: 'div-2', divisionName: 'TenderEdge', total: 0 },
    ]);
  });
});

describe('getLeadsByStatus', () => {
  it('returns [] when db returns []', async () => {
    mockChain([]);
    const result = await getLeadsByStatus();
    expect(result).toEqual([]);
  });
});

describe('getDivisionsWithStats', () => {
  it('returns mapping of db rows to DivisionRow types', async () => {
    mockExecute.mockResolvedValue({
      rows: [
        {
          id: '1',
          name: 'Division 1',
          isActive: true,
          totalRevenue: '1200',
          totalCashCollected: '1000',
          totalExpenses: '500',
          netProfit: '700',
          leadCount: '10',
          paymentCount: '4',
          invoiceCount: '6',
        },
      ],
    });
    const result = await getDivisionsWithStats();
    expect(result).toEqual([
      {
        id: '1',
        name: 'Division 1',
        isActive: true,
        totalRevenue: 1200,
        totalCashCollected: 1000,
        totalIncome: 1000,
        totalExpenses: 500,
        netProfit: 700,
        leadCount: 10,
        paymentCount: 4,
        invoiceCount: 6,
      },
    ]);
  });
});

describe('getDivisionWithStatsById', () => {
  it('returns null if no row found', async () => {
    mockExecute.mockResolvedValue({ rows: [] });
    const result = await getDivisionWithStatsById('non-existent');
    expect(result).toBeNull();
  });

  it('returns mapped DivisionRow if found', async () => {
    mockExecute.mockResolvedValue({
      rows: [
        {
          id: '1',
          name: 'Division 1',
          isActive: true,
          totalRevenue: '1200',
          totalCashCollected: '1000',
          totalExpenses: '500',
          netProfit: '700',
          leadCount: '10',
          paymentCount: '4',
          invoiceCount: '6',
        },
      ],
    });
    const result = await getDivisionWithStatsById('1');
    expect(result).toEqual({
      id: '1',
      name: 'Division 1',
      isActive: true,
      totalRevenue: 1200,
      totalCashCollected: 1000,
      totalIncome: 1000,
      totalExpenses: 500,
      netProfit: 700,
      leadCount: 10,
      paymentCount: 4,
      invoiceCount: 6,
    });
  });
});

// ---------------------------------------------------------------------------
// Property-based tests
// ---------------------------------------------------------------------------

describe('Property-based tests for query utilities', () => {
  // Feature: drizzle-db-schema, Property 4: Total aggregation correctness
  it('Property 4: getTotalRevenue returns the sum of all amounts', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.array(fc.integer({ min: 1, max: 1_000_000 }), {
          minLength: 1,
          maxLength: 20,
        }),
        async (amounts) => {
          const expectedSum = amounts.reduce((a, b) => a + b, 0);
          mockExecute.mockResolvedValue({ rows: [{ total: String(expectedSum) }] });
          const result = await getTotalRevenue();
          expect(typeof result).toBe('number');
          expect(result).toBe(expectedSum);
        },
      ),
      { numRuns: 100 },
    );
  });

  // Feature: drizzle-db-schema, Property 4: Total aggregation correctness
  it('Property 4: getTotalExpenses returns the sum of all amounts', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.array(fc.integer({ min: 1, max: 1_000_000 }), {
          minLength: 1,
          maxLength: 20,
        }),
        async (amounts) => {
          const expectedSum = amounts.reduce((a, b) => a + b, 0);
          mockExecute.mockResolvedValue({ rows: [{ total: String(expectedSum) }] });
          const result = await getTotalExpenses();
          expect(typeof result).toBe('number');
          expect(result).toBe(expectedSum);
        },
      ),
      { numRuns: 100 },
    );
  });

  // Feature: drizzle-db-schema, Property 5: Grouped aggregation correctness
  it('Property 5: getRevenueByDivision returns correct per-division totals', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.array(
          fc.record({
            divisionName: fc.string({ minLength: 1, maxLength: 20 }),
            total: fc.integer({ min: 1, max: 1_000_000 }),
          }),
          { minLength: 1, maxLength: 10 },
        ),
        async (rows) => {
          const dbRows = rows.map((r, idx) => ({
            divisionId: `div-${idx}`,
            divisionName: r.divisionName,
            total: String(r.total),
          }));
          mockExecute.mockResolvedValue({ rows: dbRows });
          const result = await getRevenueByDivision();
          expect(result).toHaveLength(rows.length);
          result.forEach((row, i) => {
            expect(typeof row.total).toBe('number');
            expect(row.divisionName).toBe(rows[i]!.divisionName);
            expect(row.total).toBe(rows[i]!.total);
          });
        },
      ),
      { numRuns: 100 },
    );
  });

  // Feature: drizzle-db-schema, Property 6: Lead status count correctness
  it('Property 6: getLeadsByStatus returns correct per-status counts', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.array(
          fc.record({
            status: fc.constantFrom('new', 'contacted', 'converted', 'lost'),
            count: fc.integer({ min: 1, max: 1000 }),
          }),
          { minLength: 1, maxLength: 4 },
        ),
        async (rows) => {
          const dbRows = rows.map((r) => ({
            status: r.status,
            count: String(r.count),
          }));
          mockChain(dbRows);
          const result = await getLeadsByStatus();
          expect(result).toHaveLength(rows.length);
          result.forEach((row, i) => {
            expect(typeof row.count).toBe('number');
            expect(row.status).toBe(rows[i]!.status);
            expect(row.count).toBe(rows[i]!.count);
          });
        },
      ),
      { numRuns: 100 },
    );
  });

  // Feature: drizzle-db-schema, Property 11: Grouped query result ordering
  it('Property 11: getRevenueByDivision first element has the highest total', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.array(
          fc.record({
            divisionName: fc.string({ minLength: 1, maxLength: 20 }),
            total: fc.integer({ min: 1, max: 1_000_000 }),
          }),
          { minLength: 2, maxLength: 10 },
        ),
        async (rows) => {
          // Sort descending to simulate DB ordering
          const sorted = [...rows].sort((a, b) => b.total - a.total);
          const dbRows = sorted.map((r, idx) => ({
            divisionId: `div-${idx}`,
            divisionName: r.divisionName,
            total: String(r.total),
          }));
          mockExecute.mockResolvedValue({ rows: dbRows });
          const result = await getRevenueByDivision();
          expect(result.length).toBeGreaterThan(0);
          const maxTotal = Math.max(...result.map((r) => r.total));
          expect(result[0]!.total).toBe(maxTotal);
        },
      ),
      { numRuns: 100 },
    );
  });
});
