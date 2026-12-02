/* eslint-disable @typescript-eslint/no-explicit-any */
import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('server-only', () => ({}));
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));

const {
  mockDb,
  mockPostExpenseJournalEntry,
  mockGetNextDocumentNumber,
  mockEmailClient,
  mockGetSessionOrRedirect,
  mockRequireRole,
  state,
} = vi.hoisted(() => {
  const state = {
    selectQueue: [] as any[][],
    txSelectQueue: [] as any[][],
    updateResults: [] as any[][],
    insertResults: [] as any[][],
    txInsertResults: [] as any[][],
    updateSets: [] as any[],
    txUpdateSets: [] as any[],
    txInsertValues: [] as any[],
    updateWheres: [] as any[],
    selectWheres: [] as any[],
    txSelectForUpdateCalls: 0,
    transactionCalls: 0,
  };

  function makeSelectChain(queue: any[][], trackWhere = false, isTx = false) {
    const chain: any = {
      from: vi.fn().mockReturnThis(),
      innerJoin: vi.fn().mockReturnThis(),
      leftJoin: vi.fn().mockReturnThis(),
      where: vi.fn((expr: any) => {
        if (trackWhere) state.selectWheres.push(expr);
        return chain;
      }),
      orderBy: vi.fn().mockReturnThis(),
      limit: vi.fn(() => Promise.resolve(queue.shift() ?? [])),
      for: vi.fn(() => {
        if (isTx) state.txSelectForUpdateCalls++;
        return Promise.resolve(queue.shift() ?? []);
      }),
      then: (resolve: any, reject: any) =>
        Promise.resolve(queue.shift() ?? []).then(resolve, reject),
    };
    return chain;
  }

  function makeUpdateChain(setsArr: any[], wheresArr: any[] | null, resultsQueue: any[][]) {
    const chain: any = {
      set: vi.fn((vals: any) => {
        setsArr.push(vals);
        return chain;
      }),
      where: vi.fn((expr: any) => {
        if (wheresArr) wheresArr.push(expr);
        return chain;
      }),
      returning: vi.fn(() => Promise.resolve(resultsQueue.shift() ?? [])),
      then: (resolve: any, reject: any) =>
        Promise.resolve(resultsQueue.shift() ?? []).then(resolve, reject),
    };
    return chain;
  }

  function makeInsertChain(valuesArr: any[], resultsQueue: any[][]) {
    const chain: any = {
      values: vi.fn((vals: any) => {
        valuesArr.push(vals);
        return chain;
      }),
      onConflictDoNothing: vi.fn(() => Promise.resolve()),
      returning: vi.fn(() => Promise.resolve(resultsQueue.shift() ?? [])),
      then: (resolve: any, reject: any) =>
        Promise.resolve(resultsQueue.shift() ?? []).then(resolve, reject),
    };
    return chain;
  }

  const mockTx: any = {
    select: vi.fn(() => makeSelectChain(state.txSelectQueue, false, true)),
    update: vi.fn(() => makeUpdateChain(state.txUpdateSets, null, state.updateResults)),
    insert: vi.fn(() => makeInsertChain(state.txInsertValues, state.txInsertResults)),
  };

  const mockDb: any = {
    select: vi.fn(() => makeSelectChain(state.selectQueue, true, false)),
    update: vi.fn(() => makeUpdateChain(state.updateSets, state.updateWheres, state.updateResults)),
    insert: vi.fn(() => makeInsertChain(state.txInsertValues, state.insertResults)),
    transaction: vi.fn(async (fn: any) => {
      state.transactionCalls++;
      return await fn(mockTx);
    }),
  };

  const mockPostExpenseJournalEntry = vi.fn().mockResolvedValue({ entryId: 'je-1' });
  const mockGetNextDocumentNumber = vi.fn().mockResolvedValue('PMG-INV-2026-099');
  const mockEmailClient = vi.fn().mockResolvedValue({ data: { id: 'email-1' }, error: null });
  const mockGetSessionOrRedirect = vi
    .fn()
    .mockResolvedValue({ user: { id: 'admin-1', role: 'admin' } });
  const mockRequireRole = vi.fn().mockReturnValue(true);

  return {
    mockDb,
    mockPostExpenseJournalEntry,
    mockGetNextDocumentNumber,
    mockEmailClient,
    mockGetSessionOrRedirect,
    mockRequireRole,
    state,
  };
});

vi.mock('@pmg/db', () => {
  const sqlFn: any = (strings: TemplateStringsArray, ...exprs: any[]) => ({
    kind: 'sql',
    text: strings.join('?'),
    exprs,
  });
  sqlFn.raw = (s: string) => s;

  return {
    getDb: vi.fn(() => mockDb),
    db: mockDb,
    eq: vi.fn((col: any, val: any) => ({ kind: 'eq', col, val })),
    ne: vi.fn((col: any, val: any) => ({ kind: 'ne', col, val })),
    and: vi.fn((...args: any[]) => ({ kind: 'and', args })),
    asc: vi.fn((col: any) => ({ kind: 'asc', col })),
    inArray: vi.fn((col: any, vals: any[]) => ({ kind: 'inArray', col, vals })),
    sql: sqlFn,
    addDays: vi.fn((dateStr: string, days: number) => {
      const d = new Date(`${dateStr}T00:00:00Z`);
      d.setUTCDate(d.getUTCDate() + days);
      return d.toISOString().slice(0, 10);
    }),
    getNextDocumentNumber: mockGetNextDocumentNumber,
    getRecurringInvoiceById: vi.fn(),
    invoices: {
      id: 'invoices.id',
      divisionId: 'invoices.divisionId',
      clientId: 'invoices.clientId',
      documentNumber: 'invoices.documentNumber',
      status: 'invoices.status',
      invoiceDate: 'invoices.invoiceDate',
      dueDate: 'invoices.dueDate',
      total: 'invoices.total',
      writeOffAmount: 'invoices.writeOffAmount',
      updatedAt: 'invoices.updatedAt',
      recurringInvoiceId: 'invoices.recurringInvoiceId',
      billingPeriod: 'invoices.billingPeriod',
    },
    billingLineItems: {
      id: 'billingLineItems.id',
      documentType: 'billingLineItems.documentType',
      documentId: 'billingLineItems.documentId',
      projectId: 'billingLineItems.projectId',
    },
    recurringExpenses: {
      id: 'recurringExpenses.id',
      divisionId: 'recurringExpenses.divisionId',
      vendorName: 'recurringExpenses.vendorName',
      category: 'recurringExpenses.category',
      frequency: 'recurringExpenses.frequency',
      amount: 'recurringExpenses.amount',
      billingCycleDay: 'recurringExpenses.billingCycleDay',
      nextDueDate: 'recurringExpenses.nextDueDate',
      lastPaidDate: 'recurringExpenses.lastPaidDate',
      status: 'recurringExpenses.status',
      autoPost: 'recurringExpenses.autoPost',
      clientId: 'recurringExpenses.clientId',
      notes: 'recurringExpenses.notes',
      updatedAt: 'recurringExpenses.updatedAt',
    },
    recurringInvoices: { id: 'recurringInvoices.id' },
    recurringLineItems: { id: 'recurringLineItems.id' },
    expenses: {
      id: 'expenses.id',
      divisionId: 'expenses.divisionId',
      clientId: 'expenses.clientId',
      date: 'expenses.date',
      category: 'expenses.category',
      description: 'expenses.description',
      amount: 'expenses.amount',
    },
    projectScheduleEntries: {
      id: 'projectScheduleEntries.id',
      clientId: 'projectScheduleEntries.clientId',
      divisionId: 'projectScheduleEntries.divisionId',
      projectReference: 'projectScheduleEntries.projectReference',
      description: 'projectScheduleEntries.description',
      closingDate: 'projectScheduleEntries.closingDate',
      actualCompletionDate: 'projectScheduleEntries.actualCompletionDate',
      submissionDate: 'projectScheduleEntries.submissionDate',
      billableQuantity: 'projectScheduleEntries.billableQuantity',
      billableAmount: 'projectScheduleEntries.billableAmount',
      billingStatus: 'projectScheduleEntries.billingStatus',
      billingPeriod: 'projectScheduleEntries.billingPeriod',
      invoiceId: 'projectScheduleEntries.invoiceId',
      invoicedAt: 'projectScheduleEntries.invoicedAt',
      createdAt: 'projectScheduleEntries.createdAt',
      updatedAt: 'projectScheduleEntries.updatedAt',
    },
    clients: {
      id: 'clients.id',
      name: 'clients.name',
      businessName: 'clients.businessName',
      divisionId: 'clients.divisionId',
      isActive: 'clients.isActive',
      billingMode: 'clients.billingMode',
    },
    divisions: {
      id: 'divisions.id',
      name: 'divisions.name',
    },
    divisionBillingSettings: {
      divisionId: 'divisionBillingSettings.divisionId',
      paymentTermsDays: 'divisionBillingSettings.paymentTermsDays',
    },
    emailAuditLog: {
      id: 'emailAuditLog.id',
      idempotencyKey: 'emailAuditLog.idempotencyKey',
      status: 'emailAuditLog.status',
    },
    user: { id: 'user.id' },
  };
});

vi.mock('@/lib/accounting/posting', () => ({
  postExpenseJournalEntry: mockPostExpenseJournalEntry,
  postInvoiceIssueJournalEntry: vi.fn().mockResolvedValue({}),
}));

vi.mock('@/lib/auth', () => ({
  getSessionOrRedirect: mockGetSessionOrRedirect,
  requireRole: mockRequireRole,
}));

vi.mock('@/lib/roles', () => ({
  hasSessionRole: mockRequireRole,
}));

vi.mock('@/lib/date-rules', () => ({
  isPeriodClosed: vi.fn().mockResolvedValue(false),
  getMinAllowedDate: vi.fn().mockResolvedValue('2026-11-01'),
  getMinDateErrorMessage: vi.fn().mockReturnValue('Closed period'),
}));

vi.mock('@/lib/server-billing-pdf', () => ({
  generateBillingPdf: vi.fn().mockResolvedValue(null),
}));

vi.mock('@/lib/portal-url', () => ({
  getPortalBaseUrl: vi.fn(() => 'https://portal.playhousemedia.co.za'),
}));

vi.mock('@pmg/emails', () => ({
  createEmailClient: vi.fn(() => mockEmailClient),
  InvoiceDeliveryEmail: vi.fn(() => null),
  DEFAULT_REPLY_TO: 'info@playhousemedia.co.za',
  DEFAULT_WEBSITE_URL: 'https://playhousemedia.co.za',
  PRIMARY_DIGEST_EMAIL: 'info@playhousemedia.co.za',
  SECONDARY_DIGEST_CC: 'hello@jacobc.co.za',
  resolveDivisionSenderName: vi.fn(() => 'PMG Team'),
  resolveFromEmail: vi.fn(() => 'noreply@info.playhousemedia.co.za'),
  resolveResendApiKey: vi.fn(() => 're_test_key'),
  resolveDefaultFromEmail: vi.fn(() => 'noreply@info.playhousemedia.co.za'),
}));

import { sweepOverdueInvoices } from '@/lib/cron/overdue-invoices';
import { autoPostRecurringExpenses } from '@/lib/cron/recurring-expenses';
import { generateConsolidatedDraftInvoices } from '@/lib/cron/consolidated-drafts';
import { setRecurringExpenseAutoPost } from '@/actions/billing/recurring';
import * as cronAuth from '@/lib/cron-auth';
import { GET as overdueRouteGET } from '@/app/api/cron/overdue-invoices/route';
import { GET as recurringExpensesRouteGET } from '@/app/api/cron/recurring-expenses/route';
import { GET as consolidatedDraftsRouteGET } from '@/app/api/cron/consolidated-drafts/route';

function resetState() {
  state.selectQueue.length = 0;
  state.txSelectQueue.length = 0;
  state.updateResults.length = 0;
  state.insertResults.length = 0;
  state.txInsertResults.length = 0;
  state.updateSets.length = 0;
  state.txUpdateSets.length = 0;
  state.txInsertValues.length = 0;
  state.updateWheres.length = 0;
  state.selectWheres.length = 0;
  state.txSelectForUpdateCalls = 0;
  state.transactionCalls = 0;
}

describe('Cron 1: Auto-Overdue Invoice Sweeper', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetState();
  });

  it('atomically marks only eligible issued/partially_paid past-due invoices with unpaid balance as overdue', async () => {
    state.updateResults.push([
      { id: 'inv-1', documentNumber: 'PMG-INV-2026-001' },
      { id: 'inv-2', documentNumber: 'PMG-INV-2026-002' },
    ]);

    const res = await sweepOverdueInvoices('2026-11-30');

    expect(res).toEqual({
      success: true,
      date: '2026-11-30',
      updatedCount: 2,
      updatedInvoiceIds: ['inv-1', 'inv-2'],
      documentNumbers: ['PMG-INV-2026-001', 'PMG-INV-2026-002'],
    });
    expect(state.updateSets).toHaveLength(1);
    expect(state.updateSets[0].status).toBe('overdue');
    expect(state.updateSets[0].updatedAt).toBeInstanceOf(Date);

    // Verify WHERE predicate excludes paid, void, draft, overdue, future due dates, and zero-balance invoices
    const whereClause = state.updateWheres[0];
    expect(whereClause.kind).toBe('and');
    expect(whereClause.args[0]).toEqual({
      kind: 'inArray',
      col: 'invoices.status',
      vals: ['issued', 'partially_paid'],
    });
    expect(whereClause.args[1].text).toContain('IS NOT NULL');
    expect(whereClause.args[2].text).toContain('<');
    expect(whereClause.args[2].exprs).toContain('2026-11-30');
    expect(whereClause.args[3].text).toContain('payment_allocations');
    expect(whereClause.args[3].text).toContain('credit_applications');
    expect(whereClause.args[3].text).toContain('> 0');
  });

  it('is idempotent when no invoices match (already overdue, paid, void, or future due date)', async () => {
    state.updateResults.push([]);

    const res = await sweepOverdueInvoices('2026-11-30');

    expect(res.success).toBe(true);
    expect(res.updatedCount).toBe(0);
    expect(res.updatedInvoiceIds).toEqual([]);
  });

  it('API route enforces authorizeCronRequest and returns 200 on success', async () => {
    vi.spyOn(cronAuth, 'authorizeCronRequest').mockReturnValueOnce(
      new Response('Unauthorized', { status: 401 }) as any,
    );
    const unauthRes = await overdueRouteGET(
      new Request('https://admin.playhousemedia.co.za/api/cron/overdue-invoices'),
    );
    expect(unauthRes.status).toBe(401);

    vi.spyOn(cronAuth, 'authorizeCronRequest').mockReturnValueOnce(null);
    state.updateResults.push([{ id: 'inv-1', documentNumber: 'PMG-INV-2026-001' }]);
    const okRes = await overdueRouteGET(
      new Request('https://admin.playhousemedia.co.za/api/cron/overdue-invoices'),
    );
    const body = await okRes.json();
    expect(okRes.status).toBe(200);
    expect(body.success).toBe(true);
    expect(body.updatedCount).toBe(1);
  });
});

describe('Cron 2: Recurring Outbound Expenses Auto-Poster & Toggle', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetState();
  });

  it('respects autoPost = false (queries only autoPost = true and skips when none match)', async () => {
    state.selectQueue.push([]);

    const res = await autoPostRecurringExpenses('2026-11-15');

    expect(res).toEqual({
      success: true,
      date: '2026-11-15',
      dueCount: 0,
      postedCount: 0,
      skippedCount: 0,
      postedExpenseIds: [],
      errors: [],
    });
    expect(state.selectWheres[0].args).toContainEqual({
      kind: 'eq',
      col: 'recurringExpenses.autoPost',
      val: true,
    });
    expect(state.selectWheres[0].args).toContainEqual({
      kind: 'eq',
      col: 'recurringExpenses.status',
      val: 'active',
    });
    expect(state.transactionCalls).toBe(0);
    expect(mockPostExpenseJournalEntry).not.toHaveBeenCalled();
  });

  it('is idempotent when [Auto: subId] expense already exists for the due date', async () => {
    const subId = 'sub-111';
    state.selectQueue.push([{ id: subId, vendorName: 'Hetzner' }]);
    // txSelect #1: FOR UPDATE recurring_expenses row
    state.txSelectQueue.push([
      {
        id: subId,
        divisionId: 'div-1',
        vendorName: 'Hetzner',
        category: 'Hosting & Infrastructure',
        frequency: 'monthly',
        amount: '550.00',
        billingCycleDay: 15,
        nextDueDate: '2026-11-15',
        status: 'active',
        autoPost: true,
        clientId: null,
        notes: 'VPS server',
      },
    ]);
    // txSelect #2: existing auto-posted expense found
    state.txSelectQueue.push([{ id: 'exp-existing' }]);

    const res = await autoPostRecurringExpenses('2026-11-15');

    expect(res.success).toBe(true);
    expect(res.postedCount).toBe(0);
    expect(res.skippedCount).toBe(1);
    expect(state.txSelectForUpdateCalls).toBe(1);
    expect(state.txInsertValues).toHaveLength(0);
    expect(mockPostExpenseJournalEntry).not.toHaveBeenCalled();
    expect(state.txUpdateSets[0]).toMatchObject({
      lastPaidDate: '2026-11-15',
      nextDueDate: '2026-12-15',
    });
  });

  it('inserts expense, posts GL entry, and advances nextDueDate + lastPaidDate atomically', async () => {
    const subId = 'sub-222';
    state.selectQueue.push([{ id: subId, vendorName: 'Anthropic' }]);
    state.txSelectQueue.push([
      {
        id: subId,
        divisionId: 'div-1',
        vendorName: 'Anthropic',
        category: 'Software & SaaS',
        frequency: 'quarterly',
        amount: '1200.00',
        billingCycleDay: 15,
        nextDueDate: '2026-11-15',
        status: 'active',
        autoPost: true,
        clientId: null,
        notes: 'Claude Pro',
      },
    ]);
    state.txSelectQueue.push([]); // no existing expense
    state.txInsertResults.push([{ id: 'exp-new-1' }]);

    const res = await autoPostRecurringExpenses('2026-11-15');

    expect(res.success).toBe(true);
    expect(res.postedCount).toBe(1);
    expect(res.postedExpenseIds).toEqual(['exp-new-1']);

    expect(state.txInsertValues[0]).toEqual({
      divisionId: 'div-1',
      clientId: null,
      date: '2026-11-15',
      category: 'Software & SaaS',
      description: `Anthropic — Claude Pro [Auto: ${subId}]`,
      amount: '1200.00',
    });

    expect(mockPostExpenseJournalEntry).toHaveBeenCalledWith(
      expect.objectContaining({
        expenseId: 'exp-new-1',
        amount: 1200,
        date: '2026-11-15',
        category: 'Software & SaaS',
        divisionId: 'div-1',
      }),
    );

    expect(state.txUpdateSets[0]).toMatchObject({
      lastPaidDate: '2026-11-15',
      nextDueDate: '2027-02-15',
    });
  });

  it('setRecurringExpenseAutoPost enforces admin role and updates autoPost', async () => {
    mockRequireRole.mockReturnValueOnce(false);
    const denied = await setRecurringExpenseAutoPost('sub-1', true);
    expect(denied.error).toContain('Unauthorized');
    expect(state.updateSets).toHaveLength(0);

    mockRequireRole.mockReturnValueOnce(true);
    state.selectQueue.push([{ nextDueDate: '2026-11-15' }]);
    const allowed = await setRecurringExpenseAutoPost('sub-1', true);
    expect(allowed.error).toBeUndefined();
    expect(state.updateSets[0]).toMatchObject({ autoPost: true });
  });

  it('API route enforces authorizeCronRequest', async () => {
    vi.spyOn(cronAuth, 'authorizeCronRequest').mockReturnValueOnce(
      new Response('Unauthorized', { status: 401 }) as any,
    );
    const unauthRes = await recurringExpensesRouteGET(
      new Request('https://admin.playhousemedia.co.za/api/cron/recurring-expenses'),
    );
    expect(unauthRes.status).toBe(401);

    vi.spyOn(cronAuth, 'authorizeCronRequest').mockReturnValueOnce(null);
    state.selectQueue.push([]);
    const okRes = await recurringExpensesRouteGET(
      new Request('https://admin.playhousemedia.co.za/api/cron/recurring-expenses'),
    );
    expect(okRes.status).toBe(200);
  });
});

describe('Cron 3: Month-End Consolidated Draft Invoice Generator', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetState();
  });

  it('self-guards and skips when today is not the end of the month (unless force=true)', async () => {
    const skipped = await generateConsolidatedDraftInvoices({ asOfDate: '2026-11-29' });

    expect(skipped).toMatchObject({
      success: true,
      skipped: true,
      date: '2026-11-29',
      period: '2026-11',
      generatedCount: 0,
      emailSent: false,
    });
    expect(mockDb.select).not.toHaveBeenCalled();
  });

  it('skips per_job clients by filtering strictly on monthly_consolidated and active clients', async () => {
    state.selectQueue.push([]); // no monthly_consolidated eligible projects

    const res = await generateConsolidatedDraftInvoices({ asOfDate: '2026-11-30' });

    expect(res.success).toBe(true);
    expect(res.skipped).toBeUndefined();
    expect(res.generatedCount).toBe(0);
    expect(state.selectWheres[0].args).toContainEqual({
      kind: 'eq',
      col: 'clients.billingMode',
      val: 'monthly_consolidated',
    });
    expect(state.selectWheres[0].args).toContainEqual({
      kind: 'eq',
      col: 'clients.isActive',
      val: true,
    });
    expect(mockEmailClient).not.toHaveBeenCalled();
  });

  it('creates Draft consolidated invoices atomically with FOR UPDATE, links projects, and sends 1 idempotent summary email', async () => {
    // 1. Eligible projects query
    state.selectQueue.push([
      {
        projectId: 'proj-1',
        clientId: 'client-1',
        projectDivisionId: 'div-tes',
        clientDivisionId: 'div-tes',
        clientName: 'Acme Corp',
        clientBusinessName: 'Acme Holdings (Pty) Ltd',
        divisionName: 'Tender Edge Solutions',
      },
      {
        projectId: 'proj-2',
        clientId: 'client-1',
        projectDivisionId: 'div-tes',
        clientDivisionId: 'div-tes',
        clientName: 'Acme Corp',
        clientBusinessName: 'Acme Holdings (Pty) Ltd',
        divisionName: 'Tender Edge Solutions',
      },
    ]);
    // 2. Admin user lookup
    state.selectQueue.push([{ id: 'admin-user-1' }]);
    // 3. Division billing settings lookup
    state.selectQueue.push([{ divisionId: 'div-tes', paymentTermsDays: 14 }]);
    // 4. Email audit log idempotency check (none yet)
    state.selectQueue.push([]);

    // Inside transaction: FOR UPDATE client lock, then FOR UPDATE projects lock
    state.txSelectQueue.push([
      {
        id: 'client-1',
        isActive: true,
        billingMode: 'monthly_consolidated',
        divisionId: 'div-tes',
      },
    ]);
    state.txSelectQueue.push([
      {
        id: 'proj-1',
        clientId: 'client-1',
        divisionId: 'div-tes',
        projectReference: 'TES-2026-001',
        description: 'Eskom Tender Pack',
        closingDate: '2026-11-20',
        actualCompletionDate: '2026-11-18',
        submissionDate: null,
        billableQuantity: '1',
        billableAmount: '3500.00',
        billingStatus: 'ready_to_bill',
        billingPeriod: '2026-11',
        invoiceId: null,
      },
      {
        id: 'proj-2',
        clientId: 'client-1',
        divisionId: 'div-tes',
        projectReference: 'TES-2026-002',
        description: 'Sanral RFP',
        closingDate: '2026-11-25',
        actualCompletionDate: null,
        submissionDate: '2026-11-24',
        billableQuantity: '2',
        billableAmount: '1500.00',
        billingStatus: 'ready_to_bill',
        billingPeriod: '2026-11',
        invoiceId: null,
      },
    ]);
    state.txInsertResults.push([{ id: 'draft-inv-1' }]);

    const res = await generateConsolidatedDraftInvoices({ asOfDate: '2026-11-30' });

    expect(res.success).toBe(true);
    expect(res.generatedCount).toBe(1);
    expect(res.emailSent).toBe(true);
    expect(res.drafts).toEqual([
      {
        invoiceId: 'draft-inv-1',
        documentNumber: 'PMG-INV-2026-099',
        clientId: 'client-1',
        clientName: 'Acme Holdings (Pty) Ltd',
        divisionId: 'div-tes',
        divisionName: 'Tender Edge Solutions',
        projectCount: 2,
        total: '6500.00',
      },
    ]);

    expect(state.txSelectForUpdateCalls).toBe(2);
    // Invoice inserted as draft
    expect(state.txInsertValues[0]).toMatchObject({
      divisionId: 'div-tes',
      clientId: 'client-1',
      documentNumber: 'PMG-INV-2026-099',
      status: 'draft',
      invoiceDate: '2026-11-30',
      dueDate: '2026-12-14',
      billingPeriod: '2026-11',
      total: '6500.00',
    });
    // Line items linked to projectId
    expect(state.txInsertValues[1]).toHaveLength(2);
    expect(state.txInsertValues[1][0]).toMatchObject({
      documentType: 'invoice',
      documentId: 'draft-inv-1',
      projectId: 'proj-1',
      lineTotal: '3500.00',
    });
    expect(state.txInsertValues[1][1]).toMatchObject({
      documentType: 'invoice',
      documentId: 'draft-inv-1',
      projectId: 'proj-2',
      lineTotal: '3000.00',
    });
    // Projects marked invoiced
    expect(state.txUpdateSets[0]).toMatchObject({
      billingStatus: 'invoiced',
      invoiceId: 'draft-inv-1',
    });
    // Summary email sent once to PRIMARY_DIGEST_EMAIL with idempotencyKey
    expect(mockEmailClient).toHaveBeenCalledTimes(1);
    expect(mockEmailClient).toHaveBeenCalledWith(
      expect.objectContaining({
        to: 'info@playhousemedia.co.za',
        idempotencyKey: 'consolidated-drafts/2026-11',
      }),
    );
  });

  it('prevents double-billing when FOR UPDATE finds projects already invoiced concurrently', async () => {
    state.selectQueue.push([
      {
        projectId: 'proj-1',
        clientId: 'client-1',
        projectDivisionId: 'div-tes',
        clientDivisionId: 'div-tes',
        clientName: 'Acme Corp',
        clientBusinessName: null,
        divisionName: 'Tender Edge Solutions',
      },
    ]);
    state.selectQueue.push([{ id: 'admin-user-1' }]);
    state.selectQueue.push([]);
    // FOR UPDATE client lock succeeds, then FOR UPDATE projects returns empty because another worker already claimed & invoiced proj-1
    state.txSelectQueue.push([
      {
        id: 'client-1',
        isActive: true,
        billingMode: 'monthly_consolidated',
        divisionId: 'div-tes',
      },
    ]);
    state.txSelectQueue.push([]);

    const res = await generateConsolidatedDraftInvoices({ asOfDate: '2026-11-30' });

    expect(res.success).toBe(true);
    expect(res.generatedCount).toBe(0);
    expect(mockGetNextDocumentNumber).not.toHaveBeenCalled();
    expect(state.txInsertValues).toHaveLength(0);
    expect(mockEmailClient).not.toHaveBeenCalled();
  });

  it('API route enforces authorizeCronRequest and forwards force=1', async () => {
    vi.spyOn(cronAuth, 'authorizeCronRequest').mockReturnValueOnce(
      new Response('Unauthorized', { status: 401 }) as any,
    );
    const unauthRes = await consolidatedDraftsRouteGET(
      new Request('https://admin.playhousemedia.co.za/api/cron/consolidated-drafts'),
    );
    expect(unauthRes.status).toBe(401);

    vi.spyOn(cronAuth, 'authorizeCronRequest').mockReturnValueOnce(null);
    state.selectQueue.push([]);
    const forcedRes = await consolidatedDraftsRouteGET(
      new Request(
        'https://admin.playhousemedia.co.za/api/cron/consolidated-drafts?force=1&date=2026-11-15',
      ),
    );
    const body = await forcedRes.json();
    expect(forcedRes.status).toBe(200);
    expect(body.success).toBe(true);
    expect(body.skipped).toBe(false);
    expect(body.date).toBe('2026-11-15');
  });
});
