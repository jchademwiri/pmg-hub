/* eslint-disable @typescript-eslint/no-explicit-any */
import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('server-only', () => ({}));
vi.mock('next/cache', () => ({
  revalidatePath: vi.fn(),
}));

interface MockClient {
  id: string;
  name: string;
  businessName: string | null;
  divisionId: string | null;
  isActive: boolean;
  billingMode: 'per_job' | 'monthly_consolidated';
}

interface MockProject {
  id: string;
  clientId: string;
  divisionId: string | null;
  projectReference: string;
  description: string | null;
  closingDate: string;
  actualCompletionDate: string | null;
  submissionDate: string | null;
  billableQuantity: string;
  billableAmount: string | null;
  billingStatus: 'unbilled' | 'ready_to_bill' | 'invoiced' | 'non_billable';
  billingPeriod: string | null;
  invoiceId: string | null;
  invoicedAt?: Date | null;
  createdAt: Date;
}

const { state, mockDb, mockEmailClient, mockGetNextDocumentNumber } = vi.hoisted(() => {
  const state = {
    clients: [] as MockClient[],
    projects: [] as MockProject[],
    divisions: [
      { id: 'div-tes', name: 'Tender Edge Solutions' },
      { id: 'div-aws', name: 'Apex Web Solutions' },
    ],
    settings: [{ divisionId: 'div-tes', paymentTermsDays: 14 }],
    users: [{ id: 'admin-user-1' }],
    invoices: [] as any[],
    lineItems: [] as any[],
    emailAuditLog: [] as any[],
    docSeq: 0,
    invSeq: 0,
    simulateConcurrentLockEmpty: false,
  };

  const mockEmailClient = vi.fn().mockResolvedValue({
    data: { id: 'resend-drafts-1' },
    error: null,
  });

  const mockGetNextDocumentNumber = vi.fn(
    async (divisionId: string, _type: string, year: number) => {
      state.docSeq += 1;
      const prefix = divisionId === 'div-tes' ? 'TES' : 'AWS';
      return `${prefix}-INV-${year}-${String(state.docSeq).padStart(3, '0')}`;
    },
  );

  const getJoinedEligibleRows = (period: string) => {
    return state.projects
      .filter((p) => {
        const client = state.clients.find((c) => c.id === p.clientId);
        if (!client || !client.isActive || client.billingMode !== 'monthly_consolidated') {
          return false;
        }
        return (
          p.billingStatus === 'ready_to_bill' &&
          p.billingPeriod === period &&
          p.invoiceId === null &&
          p.billableAmount !== null &&
          Number(p.billableAmount) > 0
        );
      })
      .map((p) => {
        const client = state.clients.find((c) => c.id === p.clientId)!;
        const effectiveDivisionId = p.divisionId ?? client.divisionId;
        const division = state.divisions.find((d) => d.id === effectiveDivisionId);
        return {
          projectId: p.id,
          id: p.id,
          projectDivisionId: p.divisionId,
          divisionId: p.divisionId,
          clientId: p.clientId,
          clientDivisionId: client.divisionId,
          clientName: client.name,
          clientBusinessName: client.businessName,
          divisionName: division?.name ?? null,
          projectReference: p.projectReference,
          description: p.description,
          closingDate: p.closingDate,
          actualCompletionDate: p.actualCompletionDate,
          submissionDate: p.submissionDate,
          billableQuantity: p.billableQuantity,
          billableAmount: p.billableAmount,
        };
      });
  };

  const makeTx = () => {
    const tx = {
      select: vi.fn(() => {
        let tableName = '';
        let targetIds: string[] = [];
        let clientIdFilter = '';
        const chain: any = {
          from: vi.fn((tbl: any) => {
            tableName = String(tbl);
            return chain;
          }),
          where: vi.fn((cond: any) => {
            if (tableName === 'clients_table') {
              clientIdFilter = cond?.args?.[1] ?? '';
              return chain;
            }
            const firstArg = cond?.args?.[0];
            if (firstArg?.op === 'inArray') {
              targetIds = firstArg.args.slice(1);
            }
            return chain;
          }),
          for: vi.fn(async () => {
            if (tableName === 'clients_table') {
              const client = state.clients.find((c) => c.id === clientIdFilter);
              return client ? [client] : [];
            }
            if (state.simulateConcurrentLockEmpty) return [];
            return state.projects.filter(
              (p) =>
                targetIds.includes(p.id) &&
                p.billingStatus === 'ready_to_bill' &&
                p.invoiceId === null &&
                p.billableAmount !== null &&
                Number(p.billableAmount) > 0,
            );
          }),
        };
        return chain;
      }),
      insert: vi.fn((table: any) => ({
        values: vi.fn((vals: any) => {
          if (String(table) === 'invoices_table') {
            return {
              returning: vi.fn(async () => {
                state.invSeq += 1;
                const id = `inv-draft-${state.invSeq}`;
                state.invoices.push({ id, ...vals });
                return [{ id }];
              }),
            };
          }
          if (Array.isArray(vals)) {
            state.lineItems.push(...vals);
          }
          return Promise.resolve();
        }),
      })),
      update: vi.fn(() => ({
        set: vi.fn((vals: any) => ({
          where: vi.fn(async (cond: any) => {
            const ids = cond?.op === 'inArray' ? cond.args.slice(1) : [];
            for (const p of state.projects) {
              if (ids.includes(p.id)) {
                Object.assign(p, vals);
              }
            }
          }),
        })),
      })),
    };
    return tx;
  };

  const mockDb = {
    select: vi.fn((cols: any) => {
      let tableName = '';
      let periodFilter = '2026-11';
      let idempotencyKeyFilter = '';

      const chain: any = {
        from: vi.fn((tbl: any) => {
          tableName = String(tbl);
          return chain;
        }),
        innerJoin: vi.fn().mockReturnThis(),
        leftJoin: vi.fn().mockReturnThis(),
        where: vi.fn((cond: any) => {
          const condStr = JSON.stringify(cond);
          const periodMatch = condStr.match(/\d{4}-\d{2}/);
          if (periodMatch) periodFilter = periodMatch[0];
          const keyMatch = condStr.match(/consolidated-drafts\/\d{4}-\d{2}/);
          if (keyMatch) idempotencyKeyFilter = keyMatch[0];
          return chain;
        }),
        orderBy: vi.fn(async () => {
          if (tableName === 'project_schedule_entries_table') {
            return getJoinedEligibleRows(periodFilter);
          }
          return [];
        }),
        limit: vi.fn(async () => {
          if (tableName === 'user_table') return state.users;
          if (tableName === 'email_audit_log_table') {
            return state.emailAuditLog.filter(
              (a) => a.idempotencyKey === idempotencyKeyFilter && a.status === 'success',
            );
          }
          return [];
        }),
        then: vi.fn((resolve: any) => {
          if (tableName === 'project_schedule_entries_table') {
            return resolve(getJoinedEligibleRows(periodFilter));
          }
          if (tableName === 'divisions_table') return resolve(state.divisions);
          if (tableName === 'division_billing_settings_table') return resolve(state.settings);
          return resolve([]);
        }),
      };
      // Handle `.from(divisions)` / `.from(divisionBillingSettings)` direct awaits
      void cols;
      return chain;
    }),
    insert: vi.fn((table: any) => ({
      values: vi.fn((vals: any) => ({
        onConflictDoNothing: vi.fn(async () => {
          if (String(table) === 'email_audit_log_table') {
            state.emailAuditLog.push(vals);
          }
        }),
      })),
    })),
    transaction: vi.fn(async (fn: any) => fn(makeTx())),
  };

  return { state, mockDb, mockEmailClient, mockGetNextDocumentNumber };
});

vi.mock('@pmg/db', () => ({
  getDb: vi.fn(() => mockDb),
  getNextDocumentNumber: mockGetNextDocumentNumber,
  addDays: vi.fn((dateStr: string, days: number) => {
    const d = new Date(`${dateStr}T00:00:00Z`);
    d.setUTCDate(d.getUTCDate() + days);
    return d.toISOString().slice(0, 10);
  }),
  clients: Object.assign('clients_table', {
    id: 'clients.id',
    name: 'clients.name',
    businessName: 'clients.business_name',
    divisionId: 'clients.division_id',
    isActive: 'clients.is_active',
    billingMode: 'clients.billing_mode',
  }),
  divisions: Object.assign('divisions_table', {
    id: 'divisions.id',
    name: 'divisions.name',
  }),
  divisionBillingSettings: Object.assign('division_billing_settings_table', {
    divisionId: 'division_billing_settings.division_id',
    paymentTermsDays: 'division_billing_settings.payment_terms_days',
  }),
  invoices: Object.assign('invoices_table', {
    id: 'invoices.id',
  }),
  billingLineItems: 'billing_line_items_table',
  projectScheduleEntries: Object.assign('project_schedule_entries_table', {
    id: 'project_schedule_entries.id',
    clientId: 'project_schedule_entries.client_id',
    divisionId: 'project_schedule_entries.division_id',
    projectReference: 'project_schedule_entries.project_reference',
    description: 'project_schedule_entries.description',
    closingDate: 'project_schedule_entries.closing_date',
    actualCompletionDate: 'project_schedule_entries.actual_completion_date',
    submissionDate: 'project_schedule_entries.submission_date',
    billableQuantity: 'project_schedule_entries.billable_quantity',
    billableAmount: 'project_schedule_entries.billable_amount',
    billingStatus: 'project_schedule_entries.billing_status',
    billingPeriod: 'project_schedule_entries.billing_period',
    invoiceId: 'project_schedule_entries.invoice_id',
    createdAt: 'project_schedule_entries.created_at',
  }),
  emailAuditLog: Object.assign('email_audit_log_table', {
    id: 'email_audit_log.id',
    idempotencyKey: 'email_audit_log.idempotency_key',
    status: 'email_audit_log.status',
  }),
  user: Object.assign('user_table', {
    id: 'user.id',
  }),
  and: (...args: any[]) => ({ op: 'and', args }),
  eq: (a: any, b: any) => ({ op: 'eq', args: [a, b] }),
  asc: (a: any) => ({ op: 'asc', args: [a] }),
  inArray: (col: any, vals: any[]) => ({ op: 'inArray', args: [col, ...vals] }),
  sql: Object.assign(
    (strings: TemplateStringsArray, ...exprs: any[]) => ({
      strings: Array.from(strings),
      exprs,
    }),
    { raw: (s: string) => s },
  ),
}));

vi.mock('@pmg/emails', () => ({
  createEmailClient: vi.fn(() => mockEmailClient),
  resolveResendApiKey: vi.fn(() => 'stub-resend-key'),
  resolveDefaultFromEmail: vi.fn(() => 'noreply@info.playhousemedia.co.za'),
  PRIMARY_DIGEST_EMAIL: 'info@playhousemedia.co.za',
  SECONDARY_DIGEST_CC: 'hello@jacobc.co.za',
}));

import { generateConsolidatedDraftInvoices } from '@/lib/cron/consolidated-drafts';
import { GET } from '@/app/api/cron/consolidated-drafts/route';
import * as cronAuth from '@/lib/cron-auth';

describe('Month-End Consolidated Draft Invoice Generator Cron', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockEmailClient.mockResolvedValue({ data: { id: 'resend-drafts-1' }, error: null });
    state.invoices = [];
    state.lineItems = [];
    state.emailAuditLog = [];
    state.docSeq = 0;
    state.invSeq = 0;
    state.simulateConcurrentLockEmpty = false;

    state.clients = [
      {
        id: 'client-consol',
        name: 'Consolidated Co',
        businessName: 'Consolidated Co (Pty) Ltd',
        divisionId: 'div-tes',
        isActive: true,
        billingMode: 'monthly_consolidated',
      },
      {
        id: 'client-per-job',
        name: 'Per Job Co',
        businessName: null,
        divisionId: 'div-tes',
        isActive: true,
        billingMode: 'per_job',
      },
    ];

    state.projects = [
      {
        id: 'proj-1',
        clientId: 'client-consol',
        divisionId: 'div-tes',
        projectReference: 'TES-2026-101',
        description: 'Tender Bid Prep',
        closingDate: '2026-11-12',
        actualCompletionDate: '2026-11-10',
        submissionDate: null,
        billableQuantity: '1',
        billableAmount: '3500.00',
        billingStatus: 'ready_to_bill',
        billingPeriod: '2026-11',
        invoiceId: null,
        createdAt: new Date('2026-11-01'),
      },
      {
        id: 'proj-2',
        clientId: 'client-consol',
        divisionId: 'div-tes',
        projectReference: 'TES-2026-102',
        description: 'Compliance Pack',
        closingDate: '2026-11-22',
        actualCompletionDate: null,
        submissionDate: '2026-11-21',
        billableQuantity: '2',
        billableAmount: '1000.00',
        billingStatus: 'ready_to_bill',
        billingPeriod: '2026-11',
        invoiceId: null,
        createdAt: new Date('2026-11-05'),
      },
      {
        id: 'proj-per-job',
        clientId: 'client-per-job',
        divisionId: 'div-tes',
        projectReference: 'TES-2026-103',
        description: 'Single Job Client',
        closingDate: '2026-11-18',
        actualCompletionDate: '2026-11-18',
        submissionDate: null,
        billableQuantity: '1',
        billableAmount: '5000.00',
        billingStatus: 'ready_to_bill',
        billingPeriod: '2026-11',
        invoiceId: null,
        createdAt: new Date('2026-11-06'),
      },
      {
        id: 'proj-already-invoiced',
        clientId: 'client-consol',
        divisionId: 'div-tes',
        projectReference: 'TES-2026-100',
        description: 'Already Billed',
        closingDate: '2026-11-03',
        actualCompletionDate: '2026-11-02',
        submissionDate: null,
        billableQuantity: '1',
        billableAmount: '2000.00',
        billingStatus: 'invoiced',
        billingPeriod: '2026-11',
        invoiceId: 'inv-existing',
        createdAt: new Date('2026-10-28'),
      },
    ];
  });

  it('skips execution on non-EOM dates unless force=true', async () => {
    const res = await generateConsolidatedDraftInvoices({ asOfDate: '2026-11-15' });

    expect(res.success).toBe(true);
    expect(res.skipped).toBe(true);
    expect(res.generatedCount).toBe(0);
    expect(state.invoices).toHaveLength(0);
    expect(mockEmailClient).not.toHaveBeenCalled();
  });

  it('runs on EOM, skips per_job clients, creates atomic Draft invoice, marks projects invoiced, and sends summary email', async () => {
    const res = await generateConsolidatedDraftInvoices({ asOfDate: '2026-11-30' });

    expect(res.success).toBe(true);
    expect(res.skipped).toBeUndefined();
    expect(res.period).toBe('2026-11');
    expect(res.generatedCount).toBe(1);
    expect(res.emailSent).toBe(true);
    expect(res.errors).toEqual([]);

    // 1 Draft invoice created for Consolidated Co (3500*1 + 1000*2 = 5500.00)
    expect(state.invoices).toHaveLength(1);
    expect(state.invoices[0]).toMatchObject({
      divisionId: 'div-tes',
      clientId: 'client-consol',
      documentNumber: 'TES-INV-2026-001',
      status: 'draft',
      invoiceDate: '2026-11-30',
      dueDate: '2026-12-14',
      billingPeriod: '2026-11',
      total: '5500.00',
    });

    // 2 line items linked via projectId
    expect(state.lineItems).toHaveLength(2);
    expect(state.lineItems.map((li) => li.projectId)).toEqual(['proj-1', 'proj-2']);

    // Projects marked invoiced with invoiceId; per_job project left ready_to_bill
    expect(state.projects.find((p) => p.id === 'proj-1')?.billingStatus).toBe('invoiced');
    expect(state.projects.find((p) => p.id === 'proj-1')?.invoiceId).toBe('inv-draft-1');
    expect(state.projects.find((p) => p.id === 'proj-2')?.billingStatus).toBe('invoiced');
    expect(state.projects.find((p) => p.id === 'proj-per-job')?.billingStatus).toBe(
      'ready_to_bill',
    );
    expect(state.projects.find((p) => p.id === 'proj-per-job')?.invoiceId).toBeNull();

    // Summary email sent to PRIMARY_DIGEST_EMAIL with plain-text fallback and logged idempotently
    expect(mockEmailClient).toHaveBeenCalledTimes(1);
    expect(mockEmailClient).toHaveBeenCalledWith(
      expect.objectContaining({
        to: 'info@playhousemedia.co.za',
        idempotencyKey: 'consolidated-drafts/2026-11',
        text: expect.stringContaining('TES-INV-2026-001'),
      }),
    );
    expect(state.emailAuditLog).toHaveLength(1);

    // Re-running on same EOM produces 0 additional drafts (no double-billing)
    const secondRun = await generateConsolidatedDraftInvoices({ asOfDate: '2026-11-30' });
    expect(secondRun.generatedCount).toBe(0);
    expect(state.invoices).toHaveLength(1);
  });

  it('prevents double-billing when FOR UPDATE lock returns 0 rows due to concurrent run', async () => {
    state.simulateConcurrentLockEmpty = true;

    const res = await generateConsolidatedDraftInvoices({ asOfDate: '2026-11-30' });

    expect(res.success).toBe(true);
    expect(res.generatedCount).toBe(0);
    expect(state.invoices).toHaveLength(0);
    expect(state.lineItems).toHaveLength(0);
    expect(mockEmailClient).not.toHaveBeenCalled();
  });

  it('does not re-send summary email when email_audit_log already recorded consolidated-drafts/period', async () => {
    state.emailAuditLog.push({
      idempotencyKey: 'consolidated-drafts/2026-11',
      status: 'success',
    });

    const res = await generateConsolidatedDraftInvoices({ asOfDate: '2026-11-30' });

    expect(res.generatedCount).toBe(1);
    expect(res.emailSent).toBe(false);
    expect(res.emailSkippedReason).toContain('already sent');
    expect(mockEmailClient).not.toHaveBeenCalled();
  });

  it('route rejects unauthorized requests and supports ?force=1&date=YYYY-MM-DD', async () => {
    vi.spyOn(cronAuth, 'authorizeCronRequest').mockReturnValueOnce(
      new Response('Unauthorized', { status: 401 }) as any,
    );
    const unauthRes = await GET(
      new Request('https://admin.playhousemedia.co.za/api/cron/consolidated-drafts'),
    );
    expect(unauthRes.status).toBe(401);

    vi.spyOn(cronAuth, 'authorizeCronRequest').mockReturnValueOnce(null);
    const okRes = await GET(
      new Request(
        'https://admin.playhousemedia.co.za/api/cron/consolidated-drafts?force=1&date=2026-11-15',
      ),
    );
    const body = await okRes.json();
    expect(okRes.status).toBe(200);
    expect(body.success).toBe(true);
    expect(body.skipped).toBe(false);
    expect(body.generatedCount).toBe(1);
  });

  it('uses exact integer rounding for fractional quantity/price (0.50 * 0.29 = 0.15) and preserves drafts on audit failure', async () => {
    state.projects = [
      {
        id: 'proj-frac',
        clientId: 'client-consol',
        divisionId: 'div-tes',
        projectReference: 'TES-2026-999',
        description: 'Fractional unit test',
        closingDate: '2026-11-28',
        actualCompletionDate: '2026-11-28',
        submissionDate: null,
        billableQuantity: '0.50',
        billableAmount: '0.29',
        billingStatus: 'ready_to_bill',
        billingPeriod: '2026-11',
        invoiceId: null,
        createdAt: new Date('2026-11-28'),
      },
    ];

    // Simulate emailAuditLog insert throwing after invoice already committed
    const origInsert = mockDb.insert;
    mockDb.insert = vi.fn((table: any) => {
      if (String(table) === 'email_audit_log_table') {
        return {
          values: vi.fn(() => ({
            onConflictDoNothing: vi.fn(async () => {
              throw new Error('audit DB timeout');
            }),
          })),
        };
      }
      return origInsert(table);
    });

    const res = await generateConsolidatedDraftInvoices({ asOfDate: '2026-11-30' });
    mockDb.insert = origInsert;

    expect(res.generatedCount).toBe(1);
    expect(res.drafts[0]?.total).toBe('0.15');
    expect(state.lineItems[0]?.lineTotal).toBe('0.15');
    expect(res.success).toBe(false);
    expect(res.errors[0]).toContain('audit DB timeout');
  });
});
