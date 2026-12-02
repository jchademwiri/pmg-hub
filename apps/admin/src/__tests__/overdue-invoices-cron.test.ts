/* eslint-disable @typescript-eslint/no-explicit-any */
import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('server-only', () => ({}));
vi.mock('next/cache', () => ({
  revalidatePath: vi.fn(),
}));

interface MockInvoiceRow {
  id: string;
  documentNumber: string;
  status: 'draft' | 'issued' | 'partially_paid' | 'paid' | 'overdue' | 'void' | 'written_off';
  dueDate: string | null;
  total: string;
  allocated: string;
  writeOffAmount: string;
  updatedAt?: Date;
}

const { state, mockDb } = vi.hoisted(() => {
  const state = {
    invoices: [] as MockInvoiceRow[],
    capturedSet: null as any,
    capturedWhere: null as any,
  };

  const flattenSqlStrings = (node: any): string => {
    if (!node) return '';
    if (typeof node === 'string') return node;
    if (Array.isArray(node)) return node.map(flattenSqlStrings).join(' ');
    if (typeof node === 'object') {
      if (node.queryChunks) return flattenSqlStrings(node.queryChunks);
      if (node.value) return flattenSqlStrings(node.value);
      if (node.args) return flattenSqlStrings(node.args);
      if (node.exprs) return flattenSqlStrings(node.exprs);
      if (node.strings) return flattenSqlStrings(node.strings);
    }
    return '';
  };

  const mockDb = {
    update: vi.fn(() => ({
      set: vi.fn((vals: any) => {
        state.capturedSet = vals;
        return {
          where: vi.fn((cond: any) => {
            state.capturedWhere = cond;
            return {
              returning: vi.fn(async () => {
                // Evaluate the exact sweeper business rules against in-memory rows
                // AND verify the serialized condition encodes those constraints.
                const condText = flattenSqlStrings(cond);
                const dateMatch = condText.match(/\d{4}-\d{2}-\d{2}/);
                const cutoffDate = dateMatch ? dateMatch[0] : '2026-11-28';

                const eligible = state.invoices.filter((inv) => {
                  if (inv.status !== 'issued' && inv.status !== 'partially_paid') return false;
                  if (!inv.dueDate || inv.dueDate >= cutoffDate) return false;
                  const unpaid =
                    Number(inv.total) - Number(inv.allocated) - Number(inv.writeOffAmount || 0);
                  return unpaid > 0;
                });

                for (const inv of eligible) {
                  inv.status = vals.status;
                  inv.updatedAt = vals.updatedAt;
                }

                return eligible.map((inv) => ({
                  id: inv.id,
                  documentNumber: inv.documentNumber,
                }));
              }),
            };
          }),
        };
      }),
    })),
  };

  return { state, mockDb };
});

vi.mock('@pmg/db', () => ({
  getDb: vi.fn(() => mockDb),
  invoices: {
    id: 'invoices.id',
    documentNumber: 'invoices.document_number',
    status: 'invoices.status',
    dueDate: 'invoices.due_date',
    total: 'invoices.total',
    writeOffAmount: 'invoices.write_off_amount',
    updatedAt: 'invoices.updated_at',
  },
  and: (...args: any[]) => ({ op: 'and', args }),
  eq: (a: any, b: any) => ({ op: 'eq', args: [a, b] }),
  inArray: (col: any, vals: any[]) => ({ op: 'inArray', args: [col, ...vals] }),
  sql: Object.assign(
    (strings: TemplateStringsArray, ...exprs: any[]) => ({
      strings: Array.from(strings),
      exprs,
    }),
    { raw: (s: string) => s },
  ),
}));

import { sweepOverdueInvoices } from '@/lib/cron/overdue-invoices';
import { GET } from '@/app/api/cron/overdue-invoices/route';
import * as cronAuth from '@/lib/cron-auth';

describe('Overdue Invoice Sweeper Cron', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    state.capturedSet = null;
    state.capturedWhere = null;
    state.invoices = [
      {
        id: 'inv-issued-overdue',
        documentNumber: 'PMG-INV-2026-001',
        status: 'issued',
        dueDate: '2026-11-15',
        total: '1500.00',
        allocated: '0.00',
        writeOffAmount: '0.00',
      },
      {
        id: 'inv-partial-overdue',
        documentNumber: 'PMG-INV-2026-002',
        status: 'partially_paid',
        dueDate: '2026-11-20',
        total: '2000.00',
        allocated: '500.00',
        writeOffAmount: '0.00',
      },
      {
        id: 'inv-paid-past-due',
        documentNumber: 'PMG-INV-2026-003',
        status: 'paid',
        dueDate: '2026-11-01',
        total: '1000.00',
        allocated: '1000.00',
        writeOffAmount: '0.00',
      },
      {
        id: 'inv-void-past-due',
        documentNumber: 'PMG-INV-2026-004',
        status: 'void',
        dueDate: '2026-11-01',
        total: '1000.00',
        allocated: '0.00',
        writeOffAmount: '0.00',
      },
      {
        id: 'inv-draft-past-due',
        documentNumber: 'PMG-INV-2026-005',
        status: 'draft',
        dueDate: '2026-11-01',
        total: '1000.00',
        allocated: '0.00',
        writeOffAmount: '0.00',
      },
      {
        id: 'inv-future-due',
        documentNumber: 'PMG-INV-2026-006',
        status: 'issued',
        dueDate: '2026-12-05',
        total: '1000.00',
        allocated: '0.00',
        writeOffAmount: '0.00',
      },
      {
        id: 'inv-due-today',
        documentNumber: 'PMG-INV-2026-007',
        status: 'issued',
        dueDate: '2026-11-28',
        total: '1000.00',
        allocated: '0.00',
        writeOffAmount: '0.00',
      },
      {
        id: 'inv-fully-allocated-still-issued',
        documentNumber: 'PMG-INV-2026-008',
        status: 'issued',
        dueDate: '2026-11-10',
        total: '1000.00',
        allocated: '800.00',
        writeOffAmount: '200.00',
      },
    ];
  });

  it('marks overdue issued/partially_paid invoices with unpaid balance and skips paid/future/void/zero-balance invoices', async () => {
    const result = await sweepOverdueInvoices('2026-11-28');

    expect(result.success).toBe(true);
    expect(result.date).toBe('2026-11-28');
    expect(result.updatedCount).toBe(2);
    expect(result.updatedInvoiceIds).toEqual(['inv-issued-overdue', 'inv-partial-overdue']);
    expect(result.documentNumbers).toEqual(['PMG-INV-2026-001', 'PMG-INV-2026-002']);

    // Verify status update payload & SQL filter clauses
    expect(state.capturedSet.status).toBe('overdue');
    expect(state.capturedSet.updatedAt).toBeInstanceOf(Date);
    const serializedWhere = JSON.stringify(state.capturedWhere);
    expect(serializedWhere).toContain('issued');
    expect(serializedWhere).toContain('partially_paid');
    expect(serializedWhere).toContain('payment_allocations');
    expect(serializedWhere).toContain('credit_applications');
    expect(serializedWhere).toContain('2026-11-28');

    // Verify skipped statuses remain untouched
    expect(state.invoices.find((i) => i.id === 'inv-paid-past-due')?.status).toBe('paid');
    expect(state.invoices.find((i) => i.id === 'inv-void-past-due')?.status).toBe('void');
    expect(state.invoices.find((i) => i.id === 'inv-draft-past-due')?.status).toBe('draft');
    expect(state.invoices.find((i) => i.id === 'inv-future-due')?.status).toBe('issued');
    expect(state.invoices.find((i) => i.id === 'inv-due-today')?.status).toBe('issued');
    expect(state.invoices.find((i) => i.id === 'inv-fully-allocated-still-issued')?.status).toBe(
      'issued',
    );
  });

  it('is idempotent when run a second time on the same date', async () => {
    const firstRun = await sweepOverdueInvoices('2026-11-28');
    expect(firstRun.updatedCount).toBe(2);

    const secondRun = await sweepOverdueInvoices('2026-11-28');
    expect(secondRun.success).toBe(true);
    expect(secondRun.updatedCount).toBe(0);
    expect(secondRun.updatedInvoiceIds).toEqual([]);
  });

  it('route rejects unauthorized requests with 401', async () => {
    vi.spyOn(cronAuth, 'authorizeCronRequest').mockReturnValue(
      new Response('Unauthorized', { status: 401 }) as any,
    );

    const res = await GET(
      new Request('https://admin.playhousemedia.co.za/api/cron/overdue-invoices'),
    );
    expect(res.status).toBe(401);
  });

  it('route returns 200 with sweep counts when authorized', async () => {
    vi.spyOn(cronAuth, 'authorizeCronRequest').mockReturnValue(null);

    const res = await GET(
      new Request('https://admin.playhousemedia.co.za/api/cron/overdue-invoices'),
    );
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body.success).toBe(true);
    expect(typeof body.updatedCount).toBe('number');
  });
});
