/* eslint-disable @typescript-eslint/no-explicit-any */
import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('server-only', () => ({}));
vi.mock('next/cache', () => ({
  revalidatePath: vi.fn(),
}));

interface MockSubscription {
  id: string;
  divisionId: string;
  vendorName: string;
  category: string;
  frequency: 'monthly' | 'quarterly' | 'semi_annually' | 'annually';
  amount: string;
  billingCycleDay: number;
  nextDueDate: string;
  lastPaidDate: string | null;
  status: 'active' | 'paused' | 'cancelled';
  autoPost: boolean;
  clientId: string | null;
  notes: string | null;
}

interface MockExpense {
  id: string;
  divisionId: string;
  clientId: string | null;
  date: string;
  category: string;
  description: string;
  amount: string;
}

const { state, mockDb, mockPostExpenseJournalEntry, mockRequireRole, mockIsPeriodClosed } =
  vi.hoisted(() => {
    const state = {
      subscriptions: [] as MockSubscription[],
      expenses: [] as MockExpense[],
      expenseSeq: 0,
      whereCaptures: [] as any[],
    };

    const mockPostExpenseJournalEntry = vi.fn().mockResolvedValue({ entryId: 'je-auto-1' });
    const mockRequireRole = vi.fn(() => true);
    const mockIsPeriodClosed = vi.fn().mockResolvedValue(false);

    const makeTx = () => {
      let lockedSubId: string | null = null;
      let selectPhase: 'sub' | 'existing' = 'sub';

      const tx = {
        select: vi.fn((cols: any) => {
          const isExistingCheck = Boolean(cols && Object.keys(cols).length === 1 && 'id' in cols);
          selectPhase = isExistingCheck ? 'existing' : 'sub';

          const chain: any = {
            from: vi.fn().mockReturnThis(),
            where: vi.fn((cond: any) => {
              state.whereCaptures.push(cond);
              if (selectPhase === 'sub' && cond?.args?.[1]) {
                lockedSubId = cond.args[1];
              }
              return chain;
            }),
            for: vi.fn(async () => {
              const sub = state.subscriptions.find((s) => s.id === lockedSubId);
              return sub ? [{ ...sub }] : [];
            }),
            limit: vi.fn(async () => {
              if (selectPhase === 'existing') {
                const sub = state.subscriptions.find((s) => s.id === lockedSubId);
                if (!sub) return [];
                const marker = `[Auto: ${sub.id}]`;
                const amt = parseFloat(sub.amount).toFixed(2);
                const hit = state.expenses.find(
                  (e) =>
                    e.divisionId === sub.divisionId &&
                    e.category === sub.category &&
                    e.amount === amt &&
                    e.date === sub.nextDueDate &&
                    e.description.includes(marker),
                );
                return hit ? [{ id: hit.id }] : [];
              }
              return [];
            }),
          };
          return chain;
        }),
        insert: vi.fn(() => ({
          values: vi.fn((vals: any) => ({
            returning: vi.fn(async () => {
              state.expenseSeq += 1;
              const id = `exp-${state.expenseSeq}`;
              state.expenses.push({ id, ...vals });
              return [{ id }];
            }),
          })),
        })),
        update: vi.fn(() => ({
          set: vi.fn((vals: any) => ({
            where: vi.fn(async (cond: any) => {
              const id = cond?.args?.[1];
              const sub = state.subscriptions.find((s) => s.id === id);
              if (sub) {
                Object.assign(sub, vals);
              }
            }),
          })),
        })),
      };
      return tx;
    };

    const mockDb = {
      select: vi.fn((cols?: any) => {
        let currentWhere: any = null;
        const runListQuery = () => {
          const condStr = JSON.stringify(currentWhere);
          const dateMatch = condStr.match(/\d{4}-\d{2}-\d{2}/);
          const todayStr = dateMatch ? dateMatch[0] : '2026-11-28';
          return state.subscriptions
            .filter(
              (s) => s.status === 'active' && s.autoPost === true && s.nextDueDate <= todayStr,
            )
            .map((s) => ({ id: s.id, vendorName: s.vendorName }));
        };
        const chain: any = {
          from: vi.fn().mockReturnThis(),
          where: vi.fn((cond: any) => {
            state.whereCaptures.push(cond);
            currentWhere = cond;
            if (cols && 'nextDueDate' in cols) {
              return chain;
            }
            return Promise.resolve(runListQuery());
          }),
          limit: vi.fn(async () => {
            const id = currentWhere?.args?.[1];
            const sub = state.subscriptions.find((s) => s.id === id);
            return sub ? [{ nextDueDate: sub.nextDueDate }] : [];
          }),
        };
        return chain;
      }),
      update: vi.fn(() => ({
        set: vi.fn((vals: any) => ({
          where: vi.fn(async (cond: any) => {
            const id = cond?.args?.[1];
            const sub = state.subscriptions.find((s) => s.id === id);
            if (sub) Object.assign(sub, vals);
          }),
        })),
      })),
      transaction: vi.fn(async (fn: any) => fn(makeTx())),
    };

    return { state, mockDb, mockPostExpenseJournalEntry, mockRequireRole, mockIsPeriodClosed };
  });

vi.mock('@pmg/db', () => ({
  getDb: vi.fn(() => mockDb),
  recurringExpenses: {
    id: 'recurring_expenses.id',
    divisionId: 'recurring_expenses.division_id',
    vendorName: 'recurring_expenses.vendor_name',
    category: 'recurring_expenses.category',
    frequency: 'recurring_expenses.frequency',
    amount: 'recurring_expenses.amount',
    billingCycleDay: 'recurring_expenses.billing_cycle_day',
    nextDueDate: 'recurring_expenses.next_due_date',
    lastPaidDate: 'recurring_expenses.last_paid_date',
    status: 'recurring_expenses.status',
    autoPost: 'recurring_expenses.auto_post',
    clientId: 'recurring_expenses.client_id',
    notes: 'recurring_expenses.notes',
    updatedAt: 'recurring_expenses.updated_at',
  },
  expenses: {
    id: 'expenses.id',
    divisionId: 'expenses.division_id',
    category: 'expenses.category',
    amount: 'expenses.amount',
    date: 'expenses.date',
    description: 'expenses.description',
  },
  recurringInvoices: {},
  recurringLineItems: {},
  invoices: {},
  billingLineItems: {},
  clients: {},
  divisions: {},
  divisionBillingSettings: {},
  emailAuditLog: {},
  user: {},
  getNextDocumentNumber: vi.fn(),
  addDays: vi.fn(),
  getRecurringInvoiceById: vi.fn(),
  and: (...args: any[]) => ({ op: 'and', args }),
  eq: (a: any, b: any) => ({ op: 'eq', args: [a, b] }),
  ne: (a: any, b: any) => ({ op: 'ne', args: [a, b] }),
  sql: Object.assign(
    (strings: TemplateStringsArray, ...exprs: any[]) => ({
      strings: Array.from(strings),
      exprs,
    }),
    { raw: (s: string) => s },
  ),
}));

vi.mock('@/lib/accounting/posting', () => ({
  postExpenseJournalEntry: mockPostExpenseJournalEntry,
  postInvoiceIssueJournalEntry: vi.fn(),
}));

vi.mock('@/lib/auth', () => ({
  getSessionOrRedirect: vi.fn(async () => ({ user: { id: 'admin-1', role: 'admin' } })),
  requireRole: mockRequireRole,
}));

vi.mock('@/lib/roles', () => ({
  hasSessionRole: mockRequireRole,
}));

vi.mock('@/lib/date-rules', () => ({
  isPeriodClosed: mockIsPeriodClosed,
  getMinAllowedDate: vi.fn().mockResolvedValue('2026-01-01'),
  getMinDateErrorMessage: vi.fn().mockReturnValue('Closed period'),
}));

import { autoPostRecurringExpenses } from '@/lib/cron/recurring-expenses';
import {
  markRecurringExpenseAsPaid,
  setRecurringExpenseAutoPost,
} from '@/actions/billing/recurring';
import { GET } from '@/app/api/cron/recurring-expenses/route';
import * as cronAuth from '@/lib/cron-auth';

describe('Recurring Outbound Expenses Auto-Poster Cron', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockRequireRole.mockReturnValue(true);
    mockIsPeriodClosed.mockResolvedValue(false);
    mockPostExpenseJournalEntry.mockResolvedValue({ entryId: 'je-auto-1' });
    state.expenses = [];
    state.expenseSeq = 0;
    state.whereCaptures = [];
    state.subscriptions = [
      {
        id: 'sub-auto-monthly',
        divisionId: 'div-pmg',
        vendorName: 'Anthropic Claude',
        category: 'Software & SaaS',
        frequency: 'monthly',
        amount: '450.00',
        billingCycleDay: 28,
        nextDueDate: '2026-01-28',
        lastPaidDate: null,
        status: 'active',
        autoPost: true,
        clientId: null,
        notes: 'Team plan',
      },
      {
        id: 'sub-manual-only',
        divisionId: 'div-pmg',
        vendorName: 'Manual Vendor',
        category: 'Software & SaaS',
        frequency: 'monthly',
        amount: '300.00',
        billingCycleDay: 1,
        nextDueDate: '2026-01-01',
        lastPaidDate: null,
        status: 'active',
        autoPost: false,
        clientId: null,
        notes: null,
      },
      {
        id: 'sub-paused-auto',
        divisionId: 'div-pmg',
        vendorName: 'Paused Vendor',
        category: 'Hosting & Infrastructure',
        frequency: 'monthly',
        amount: '200.00',
        billingCycleDay: 1,
        nextDueDate: '2026-01-01',
        lastPaidDate: null,
        status: 'paused',
        autoPost: true,
        clientId: null,
        notes: null,
      },
      {
        id: 'sub-future-due',
        divisionId: 'div-pmg',
        vendorName: 'Future Vendor',
        category: 'Hosting & Infrastructure',
        frequency: 'quarterly',
        amount: '900.00',
        billingCycleDay: 15,
        nextDueDate: '2026-02-15',
        lastPaidDate: null,
        status: 'active',
        autoPost: true,
        clientId: null,
        notes: null,
      },
    ];
  });

  it('respects autoPost=false, paused status, and future due dates; posts expense + GL and advances nextDueDate', async () => {
    const result = await autoPostRecurringExpenses('2026-01-28');

    expect(result.success).toBe(true);
    expect(result.dueCount).toBe(1);
    expect(result.postedCount).toBe(1);
    expect(result.skippedCount).toBe(0);
    expect(result.postedExpenseIds).toEqual(['exp-1']);
    expect(result.errors).toEqual([]);

    // Expense created with [Auto: id] marker and nextDueDate as expense date
    expect(state.expenses).toHaveLength(1);
    expect(state.expenses[0]).toMatchObject({
      divisionId: 'div-pmg',
      date: '2026-01-28',
      category: 'Software & SaaS',
      amount: '450.00',
      description: 'Anthropic Claude — Team plan [Auto: sub-auto-monthly]',
    });

    // GL posted inside tx
    expect(mockPostExpenseJournalEntry).toHaveBeenCalledTimes(1);
    expect(mockPostExpenseJournalEntry).toHaveBeenCalledWith(
      expect.objectContaining({
        expenseId: 'exp-1',
        amount: 450,
        date: '2026-01-28',
        category: 'Software & SaaS',
        divisionId: 'div-pmg',
      }),
    );

    // nextDueDate and lastPaidDate advanced
    const postedSub = state.subscriptions.find((s) => s.id === 'sub-auto-monthly')!;
    expect(postedSub.lastPaidDate).toBe('2026-01-28');
    expect(postedSub.nextDueDate).toBe('2026-02-28');

    // Non-autoPost subscription untouched
    const manualSub = state.subscriptions.find((s) => s.id === 'sub-manual-only')!;
    expect(manualSub.lastPaidDate).toBeNull();
    expect(manualSub.nextDueDate).toBe('2026-01-01');
  });

  it('is idempotent when matching [Auto: id] expense already exists for the due date and advances schedule', async () => {
    state.expenses.push({
      id: 'exp-existing',
      divisionId: 'div-pmg',
      clientId: null,
      date: '2026-01-28',
      category: 'Software & SaaS',
      description: 'Anthropic Claude — Team plan [Auto: sub-auto-monthly]',
      amount: '450.00',
    });

    const result = await autoPostRecurringExpenses('2026-01-28');

    expect(result.success).toBe(true);
    expect(result.dueCount).toBe(1);
    expect(result.postedCount).toBe(0);
    expect(result.skippedCount).toBe(1);
    expect(state.expenses).toHaveLength(1);
    expect(mockPostExpenseJournalEntry).not.toHaveBeenCalled();

    // Schedule advances so a restored nextDueDate doesn't get permanently stuck
    const sub = state.subscriptions.find((s) => s.id === 'sub-auto-monthly')!;
    expect(sub.lastPaidDate).toBe('2026-01-28');
    expect(sub.nextDueDate).toBe('2026-02-28');
  });

  it('records error and does not advance nextDueDate when GL posting fails', async () => {
    mockPostExpenseJournalEntry.mockResolvedValueOnce({
      error: 'Accounting period 2026-01 is closed.',
    });

    const result = await autoPostRecurringExpenses('2026-01-28');

    expect(result.success).toBe(false);
    expect(result.postedCount).toBe(0);
    expect(result.errors).toEqual([
      'Anthropic Claude (sub-auto-monthly): Accounting period 2026-01 is closed.',
    ]);
    const sub = state.subscriptions.find((s) => s.id === 'sub-auto-monthly')!;
    expect(sub.nextDueDate).toBe('2026-01-28');
  });

  it('setRecurringExpenseAutoPost enforces admin role, rejects closed nextDueDate, and updates autoPost', async () => {
    mockRequireRole.mockReturnValueOnce(false);
    const forbidden = await setRecurringExpenseAutoPost('sub-manual-only', true);
    expect(forbidden.error).toContain('Unauthorized');
    expect(state.subscriptions.find((s) => s.id === 'sub-manual-only')?.autoPost).toBe(false);

    mockRequireRole.mockReturnValueOnce(true);
    mockIsPeriodClosed.mockResolvedValueOnce(true);
    const closedPeriodRes = await setRecurringExpenseAutoPost('sub-manual-only', true);
    expect(closedPeriodRes.error).toContain('closed accounting period');
    expect(state.subscriptions.find((s) => s.id === 'sub-manual-only')?.autoPost).toBe(false);

    mockRequireRole.mockReturnValueOnce(true);
    mockIsPeriodClosed.mockResolvedValueOnce(false);
    const allowed = await setRecurringExpenseAutoPost('sub-manual-only', true);
    expect(allowed.error).toBeUndefined();
    expect(state.subscriptions.find((s) => s.id === 'sub-manual-only')?.autoPost).toBe(true);
  });

  it('markRecurringExpenseAsPaid rejects stale expectedDueDate and existing [Auto: id] expenses under lock', async () => {
    // Case 1: expectedDueDate no longer matches locked row nextDueDate (cron already advanced it)
    const staleRes = await markRecurringExpenseAsPaid('sub-auto-monthly', {
      paymentDate: '2026-02-28',
      actualAmount: 450,
      expectedDueDate: '2026-01-01',
    });
    expect(staleRes.error).toContain('already been processed or rescheduled');
    expect(state.expenses).toHaveLength(0);

    // Case 2: [Auto: id] expense already exists for current nextDueDate
    state.expenses.push({
      id: 'exp-auto-dup',
      divisionId: 'div-pmg',
      clientId: null,
      date: '2026-01-28',
      category: 'Software & SaaS',
      description: 'Anthropic Claude — Team plan [Auto: sub-auto-monthly]',
      amount: '450.00',
    });
    const dupRes = await markRecurringExpenseAsPaid('sub-auto-monthly', {
      paymentDate: '2026-01-28',
      actualAmount: 450,
      expectedDueDate: '2026-01-28',
    });
    expect(dupRes.error).toContain('already auto-posted');
    expect(state.expenses).toHaveLength(1);
  });

  it('route rejects unauthorized requests with 401 and returns 200 on success', async () => {
    vi.spyOn(cronAuth, 'authorizeCronRequest').mockReturnValueOnce(
      new Response('Unauthorized', { status: 401 }) as any,
    );
    const unauthRes = await GET(
      new Request('https://admin.playhousemedia.co.za/api/cron/recurring-expenses'),
    );
    expect(unauthRes.status).toBe(401);

    vi.spyOn(cronAuth, 'authorizeCronRequest').mockReturnValueOnce(null);
    const okRes = await GET(
      new Request('https://admin.playhousemedia.co.za/api/cron/recurring-expenses'),
    );
    const body = await okRes.json();
    expect(okRes.status).toBe(200);
    expect(body.success).toBe(true);
  });
});
