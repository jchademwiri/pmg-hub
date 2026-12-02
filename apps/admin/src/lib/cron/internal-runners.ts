import 'server-only';

import React from 'react';
import {
  getDb,
  clients,
  divisions,
  divisionBillingSettings,
  invoices,
  income,
  billingLineItems,
  recurringInvoices,
  recurringLineItems,
  creditNotes,
  emailAuditLog,
  user,
  eq,
  ne,
  and,
  asc,
  desc,
  sql,
  addDays,
  getNextDocumentNumber,
  getSnapshotByPeriod,
  getFinancialSummaryForPeriod,
  insertSnapshot,
  closePeriod,
} from '@pmg/db';
import {
  createEmailClient,
  BillingDigestEmail,
  InvoiceDeliveryEmail,
  StatementDeliveryEmail,
  OutstandingReminderEmail,
  DEFAULT_REPLY_TO,
  DEFAULT_WEBSITE_URL,
  PRIMARY_DIGEST_EMAIL,
  SECONDARY_DIGEST_CC,
  resolveDivisionSenderName,
  resolveFromEmail,
  resolveResendApiKey,
  resolveDefaultFromEmail,
  type BillingDigestDispatchItem,
  type BillingDigestSkippedItem,
  type BillingDigestUpcomingItem,
} from '@pmg/emails';
import { postInvoiceIssueJournalEntry } from '@/lib/accounting/posting';
import { executeAutoClosePreviousMonth } from '@/lib/accounting/pre-close';
import { getSASTToday, fmtDate, formatZAR, getEndOfMonth } from '@/lib/format';
import { generateBillingPdf } from '@/lib/server-billing-pdf';
import { getPortalBaseUrl } from '@/lib/portal-url';

export type StatementRunType = 'auto' | 'retainer_cycle' | 'month_end' | 'overdue_only';

export interface StatementRunResult {
  success?: boolean;
  error?: string;
  runType?: string;
  generatedCount?: number;
  skippedZeroBalance?: number;
  errors?: string[];
}

export interface BillingDigestResult {
  success: boolean;
  message?: string;
  error?: string;
  resendEmailId?: string | null;
  dispatchesCount: number;
  skippedCount: number;
  errorsCount: number;
}

export type RecurringFrequency = 'monthly' | 'quarterly' | 'semi_annually' | 'annually';

const FREQUENCY_MONTHS: Record<RecurringFrequency, number> = {
  monthly: 1,
  quarterly: 3,
  semi_annually: 6,
  annually: 12,
};

function advanceNextRunDate(
  dateStr: string,
  cycleDay = 26,
  frequency: RecurringFrequency = 'monthly',
): string {
  const [y, m] = dateStr.split('-').map(Number);
  const stepMonths = FREQUENCY_MONTHS[frequency] ?? 1;
  const totalMonths = y! * 12 + (m! - 1) + stepMonths;
  const nextYear = Math.floor(totalMonths / 12);
  const nextMonth = totalMonths % 12; // 0-11
  const maxDays = new Date(Date.UTC(nextYear, nextMonth + 1, 0)).getUTCDate();
  const safeDay = Math.min(Math.max(1, cycleDay), maxDays);
  const d = new Date(Date.UTC(nextYear, nextMonth, safeDay));
  return d.toISOString().slice(0, 10);
}

function formatMoney(amount: string) {
  return `R ${Number(amount).toLocaleString('en-ZA', { minimumFractionDigits: 2 })}`;
}

async function sendRecurringInvoiceEmail(params: {
  invoiceId: string;
  clientId: string;
  divisionId: string;
  documentNumber: string;
  invoiceDate: string;
  dueDate: string;
  reference: string | null;
  total: string;
  sentBy?: string;
}): Promise<{ error?: string }> {
  const db = getDb();

  const [client] = await db.select().from(clients).where(eq(clients.id, params.clientId));
  if (!client?.email) return { error: `Client has no email address on file.` };

  const [division] = await db.select().from(divisions).where(eq(divisions.id, params.divisionId));
  const divisionName = division?.name;

  const [billingConfig] = await db
    .select()
    .from(divisionBillingSettings)
    .where(eq(divisionBillingSettings.divisionId, params.divisionId));

  const [invoicePdf, statementPdf] = await Promise.all([
    generateBillingPdf('invoice', params.invoiceId),
    generateBillingPdf('statement', params.clientId, {
      statementType: 'outstanding',
      divisionId: params.divisionId,
    }),
  ]);

  if (!invoicePdf) return { error: 'Failed to generate invoice PDF.' };

  const apiKey = resolveResendApiKey(divisionName);
  const defaultFrom = resolveDefaultFromEmail(divisionName);
  const fromName = resolveDivisionSenderName(divisionName);
  const fromEmail = resolveFromEmail(billingConfig?.divisionWebsite, defaultFrom);

  const emailClient = createEmailClient({
    apiKey,
    from: `${fromName} <${fromEmail}>`,
    adminEmail: fromEmail,
  });

  const portalUrl = `${getPortalBaseUrl()}/invoices/${params.invoiceId}`;

  const emailProps = {
    clientName: client.businessName || client.name || 'Client',
    documentNumber: params.documentNumber,
    invoiceDate: fmtDate(params.invoiceDate),
    dueDate: fmtDate(params.dueDate),
    totalAmount: formatMoney(params.total),
    reference: params.reference || undefined,
    companyName: divisionName || 'Playhouse Media Group',
    primaryColor: '#1d4ed8',
    websiteUrl: billingConfig?.divisionWebsite || DEFAULT_WEBSITE_URL,
    logoUrl: billingConfig?.logoUrl || undefined,
    hasStatementAttached: !!statementPdf,
    portalUrl,
    bankDetails: billingConfig
      ? {
          bankName: billingConfig.bankName || '',
          accountName: billingConfig.bankAccountName || '',
          accountNumber: billingConfig.bankAccountNumber || '',
          branchCode: billingConfig.bankBranchCode || '',
        }
      : undefined,
  };

  const attachments = [{ filename: `${params.documentNumber}.pdf`, content: invoicePdf.buffer }];
  if (statementPdf) {
    const clientCleanName = (client.businessName || client.name || 'Client').replace(
      /[^a-zA-Z0-9]/g,
      '_',
    );
    attachments.push({
      filename: `Statement-${clientCleanName}.pdf`,
      content: statementPdf.buffer,
    });
  }

  const idempotencyKey = `recurring-invoice/${params.invoiceId}`;
  const subject = `Invoice ${params.documentNumber} from ${divisionName || 'Playhouse Media Group'}`;

  const { data, error } = await emailClient({
    to: client.email,
    subject,
    react: React.createElement(InvoiceDeliveryEmail, emailProps),
    replyTo: DEFAULT_REPLY_TO,
    attachments,
    idempotencyKey,
  });

  if (params.sentBy && params.sentBy !== 'system') {
    await db
      .insert(emailAuditLog)
      .values({
        resendEmailId: data?.id ?? null,
        emailType: 'invoice',
        recipientEmail: client.email,
        subject,
        clientId: client.id,
        divisionId: division?.id ?? null,
        sentBy: params.sentBy,
        status: error ? 'failed' : 'success',
        errorMessage: error?.message ?? null,
        idempotencyKey,
        customizationDetails: {
          hasStatementAttached: !!statementPdf,
          documentNumber: params.documentNumber,
          invoiceId: params.invoiceId,
          total: params.total,
        },
      })
      .onConflictDoNothing();
  }

  if (error) return { error: `Failed to deliver email: ${error.message}` };
  return {};
}

export async function runRecurringBillingInternal(
  asOfDate?: string,
  options?: { userId?: string },
): Promise<{ error?: string; generatedCount?: number; emailFailureCount?: number }> {
  try {
    const db = getDb();
    let currentUserId: string;

    if (options?.userId) {
      currentUserId = options.userId;
    } else {
      const [adminUser] = await db.select({ id: user.id }).from(user).limit(1);
      currentUserId = adminUser?.id ?? 'system';
    }

    const todayStr = asOfDate || getSASTToday();

    const dueSchedules = await db
      .select()
      .from(recurringInvoices)
      .where(
        and(
          eq(recurringInvoices.status, 'active'),
          sql`${recurringInvoices.nextRunDate} <= ${todayStr}::date`,
        ),
      );

    if (dueSchedules.length === 0) {
      return { generatedCount: 0 };
    }

    let generatedCount = 0;
    let emailFailureCount = 0;

    for (const schedule of dueSchedules) {
      if (schedule.endDate && schedule.nextRunDate > schedule.endDate) {
        await db
          .update(recurringInvoices)
          .set({ status: 'paused', updatedAt: new Date() })
          .where(eq(recurringInvoices.id, schedule.id));
        continue;
      }

      const lineItems = await db
        .select()
        .from(recurringLineItems)
        .where(eq(recurringLineItems.recurringInvoiceId, schedule.id));

      if (lineItems.length === 0) continue;

      const invoiceDate = todayStr;
      const dueDate =
        schedule.dueDaysOffset != null && Number.isFinite(schedule.dueDaysOffset)
          ? addDays(invoiceDate, Math.max(0, schedule.dueDaysOffset))
          : getEndOfMonth(invoiceDate);
      const billingPeriod = invoiceDate.slice(0, 7);

      const [existing] = await db
        .select({ id: invoices.id })
        .from(invoices)
        .where(
          and(
            eq(invoices.recurringInvoiceId, schedule.id),
            eq(invoices.billingPeriod, billingPeriod),
            ne(invoices.status, 'void'),
          ),
        )
        .limit(1);
      if (existing) continue;

      const year = Number(invoiceDate.slice(0, 4));
      const documentNumber = await getNextDocumentNumber(schedule.divisionId, 'invoice', year);

      let insertedInvoiceId: string | undefined;

      try {
        await db.transaction(async (tx) => {
          const [inv] = await tx
            .insert(invoices)
            .values({
              divisionId: schedule.divisionId,
              clientId: schedule.clientId,
              documentNumber,
              status: 'issued',
              invoiceDate,
              dueDate,
              reference: schedule.reference ?? 'Monthly Retainer & Hosting',
              subtotal: schedule.subtotal,
              discountType: schedule.discountType,
              discountValue: schedule.discountValue,
              discountAmount: schedule.discountAmount,
              vatEnabled: schedule.vatEnabled,
              vatAmount: schedule.vatAmount,
              total: schedule.total,
              notes: schedule.notes,
              terms: schedule.terms,
              recurringInvoiceId: schedule.id,
              billingPeriod,
              createdBy: currentUserId,
            })
            .returning({ id: invoices.id });

          if (!inv) throw new Error('Failed to generate invoice.');
          insertedInvoiceId = inv.id;

          await tx.insert(billingLineItems).values(
            lineItems.map((li) => ({
              documentType: 'invoice' as const,
              documentId: inv.id,
              sortOrder: li.sortOrder,
              itemId: li.itemId,
              description: li.description,
              quantity: li.quantity,
              unitPrice: li.unitPrice,
              discountType: li.discountType,
              discountValue: li.discountValue,
              discountAmount: li.discountAmount,
              vatRate: li.vatRate,
              lineTotal: li.lineTotal,
            })),
          );

          const netRevenue =
            Math.round(
              (parseFloat(schedule.subtotal) - parseFloat(schedule.discountAmount || '0')) * 100,
            ) / 100;

          const glRes = await postInvoiceIssueJournalEntry({
            invoiceId: inv.id,
            amount: parseFloat(schedule.total),
            subtotal: netRevenue,
            vatAmount: parseFloat(schedule.vatAmount || '0'),
            vatEnabled: schedule.vatEnabled,
            date: invoiceDate,
            description: `Recurring Invoice ${documentNumber} - ${schedule.reference || 'Retainer'}`,
            divisionId: schedule.divisionId,
            tx,
          });
          if (glRes.error) {
            throw new Error(glRes.error);
          }

          const nextDate = advanceNextRunDate(
            invoiceDate,
            schedule.billingCycleDay,
            (schedule.frequency as RecurringFrequency) || 'monthly',
          );
          const reachedEndDate = schedule.endDate != null && nextDate > schedule.endDate;
          await tx
            .update(recurringInvoices)
            .set({
              lastRunDate: invoiceDate,
              nextRunDate: nextDate,
              status: reachedEndDate ? 'paused' : schedule.status,
              updatedAt: new Date(),
            })
            .where(eq(recurringInvoices.id, schedule.id));

          generatedCount++;
        });
      } catch (err) {
        const code = (err as { code?: string })?.code;
        if (code === '23505') continue;
        throw err;
      }

      if (schedule.autoSendEmail && insertedInvoiceId) {
        const emailResult = await sendRecurringInvoiceEmail({
          invoiceId: insertedInvoiceId,
          clientId: schedule.clientId,
          divisionId: schedule.divisionId,
          documentNumber,
          invoiceDate,
          dueDate,
          reference: schedule.reference,
          total: schedule.total,
          sentBy: currentUserId,
        });
        if (emailResult.error) {
          console.error(`Failed to email recurring invoice ${documentNumber}:`, emailResult.error);
          emailFailureCount++;
        }
      }
    }

    return { generatedCount, emailFailureCount };
  } catch (err) {
    console.error('Failed to trigger recurring billing:', err);
    return { error: 'Failed to process recurring invoices.' };
  }
}

async function getInternalClientOutstandingInvoices(clientId: string, divisionId?: string) {
  const db = getDb();
  const conditions = [
    eq(invoices.clientId, clientId),
    sql`${invoices.status} IN ('issued', 'partially_paid', 'overdue')`,
  ];
  if (divisionId) {
    conditions.push(eq(invoices.divisionId, divisionId));
  }

  const rows = await db
    .select({
      id: invoices.id,
      documentNumber: invoices.documentNumber,
      invoiceDate: invoices.invoiceDate,
      dueDate: invoices.dueDate,
      total: invoices.total,
      writeOffAmount: invoices.writeOffAmount,
      divisionId: invoices.divisionId,
      allocatedAmount: sql<string>`(
        COALESCE((SELECT SUM(amount) FROM payment_allocations WHERE invoice_id = invoices.id), 0)
        +
        COALESCE((SELECT SUM(amount) FROM credit_applications WHERE invoice_id = invoices.id), 0)
      )::text`,
    })
    .from(invoices)
    .where(and(...conditions))
    .groupBy(
      invoices.id,
      invoices.documentNumber,
      invoices.invoiceDate,
      invoices.dueDate,
      invoices.total,
      invoices.writeOffAmount,
      invoices.divisionId,
    )
    .orderBy(asc(invoices.invoiceDate));

  return rows.map((r) => {
    const total = parseFloat(r.total);
    const allocated = parseFloat(r.allocatedAmount);
    const writeOff = parseFloat(r.writeOffAmount || '0');
    const outstanding = Math.max(0, total - allocated - writeOff);
    return {
      id: r.id,
      documentNumber: r.documentNumber,
      invoiceDate: r.invoiceDate,
      dueDate: r.dueDate,
      total,
      allocated,
      outstanding,
      divisionId: r.divisionId,
    };
  });
}

export async function runAutomatedStatementsInternal(
  asOfDate?: string,
  options?: { runType?: StatementRunType; userId?: string },
): Promise<StatementRunResult> {
  try {
    const db = getDb();
    let currentUserId = options?.userId ?? '';
    if (!currentUserId) {
      const [adminUser] = await db.select({ id: user.id }).from(user).limit(1);
      currentUserId = adminUser?.id ?? '';
    }

    const todayStr = asOfDate || getSASTToday();
    const todayDay = parseInt(todayStr.slice(8, 10), 10);
    const isLastDayOfMonth = todayStr === getEndOfMonth(todayStr);

    let effectiveRunType = options?.runType || 'auto';
    if (effectiveRunType === 'auto') {
      if (todayDay === 26) {
        effectiveRunType = 'retainer_cycle';
      } else if (isLastDayOfMonth) {
        effectiveRunType = 'month_end';
      } else if (todayDay === 8) {
        effectiveRunType = 'overdue_only';
      } else {
        return {
          success: true,
          runType: 'none',
          generatedCount: 0,
          skippedZeroBalance: 0,
        };
      }
    }

    const currentMonthStart = `${todayStr.slice(0, 7)}-01`;
    const allDivisions = await db.select().from(divisions);
    const divisionSettingsRows = await db.select().from(divisionBillingSettings);
    const settingsMap = new Map(divisionSettingsRows.map((s) => [s.divisionId, s]));

    let generatedCount = 0;
    let skippedZeroBalance = 0;
    const errors: string[] = [];

    for (const division of allDivisions) {
      const divSetting = settingsMap.get(division.id);
      const divisionName = division.name;

      const clientConditions = [
        eq(clients.divisionId, division.id),
        eq(clients.isActive, true),
        eq(clients.excludeFromAutoStatements, false),
      ];

      if (effectiveRunType === 'retainer_cycle') {
        clientConditions.push(eq(clients.isRetainer, true));
      }

      const divisionClients = await db
        .select()
        .from(clients)
        .where(and(...clientConditions));

      for (const client of divisionClients) {
        if (!client.email) continue;

        const outstandingInvoices = await getInternalClientOutstandingInvoices(
          client.id,
          division.id,
        );

        if (effectiveRunType === 'overdue_only') {
          const overdueInvoices = outstandingInvoices.filter(
            (inv) => inv.dueDate && inv.dueDate < todayStr && inv.outstanding > 0,
          );
          const totalOverdue = overdueInvoices.reduce((sum, inv) => sum + inv.outstanding, 0);

          if (totalOverdue <= 0) {
            skippedZeroBalance++;
            continue;
          }

          const idempotencyKey = `auto-overdue-8th/${division.id}/${client.id}/${todayStr}`;

          const [existingAudit] = await db
            .select({ id: emailAuditLog.id, status: emailAuditLog.status })
            .from(emailAuditLog)
            .where(eq(emailAuditLog.idempotencyKey, idempotencyKey))
            .limit(1);

          if (existingAudit?.status === 'success') {
            generatedCount++;
            continue;
          }

          const apiKey = resolveResendApiKey(divisionName);
          const defaultFrom = resolveDefaultFromEmail(divisionName);
          const fromName = resolveDivisionSenderName(divisionName);
          const fromEmail = resolveFromEmail(divSetting?.divisionWebsite, defaultFrom);
          const emailClient = createEmailClient({
            apiKey,
            from: `${fromName} <${fromEmail}>`,
            adminEmail: fromEmail,
          });

          const headlineInvoice = overdueInvoices[0]!;
          const portalUrl =
            overdueInvoices.length > 1
              ? `${getPortalBaseUrl()}/statements`
              : `${getPortalBaseUrl()}/invoices/${headlineInvoice.id}`;

          const headlineDocNumber =
            overdueInvoices.length > 1
              ? `${headlineInvoice.documentNumber} (+${overdueInvoices.length - 1} more)`
              : headlineInvoice.documentNumber;

          const emailProps = {
            clientName: client.businessName || client.name,
            documentNumber: headlineDocNumber,
            invoiceDate: fmtDate(headlineInvoice.invoiceDate),
            dueDate: headlineInvoice.dueDate ? fmtDate(headlineInvoice.dueDate) : 'N/A',
            totalAmount: formatZAR(headlineInvoice.total),
            outstandingAmount: formatZAR(totalOverdue),
            reminderType: 'overdue' as const,
            portalUrl,
            personalMessage:
              'This is a friendly follow-up regarding overdue invoices from the previous month. Please settle the outstanding balance, or let us know if you have already transferred payment.',
            bankDetails: divSetting
              ? {
                  bankName: divSetting.bankName || '',
                  accountName: divSetting.bankAccountName || '',
                  accountNumber: divSetting.bankAccountNumber || '',
                  branchCode: divSetting.bankBranchCode || '',
                }
              : undefined,
            companyName: divisionName || 'Playhouse Media Group',
            primaryColor: '#1d4ed8',
            websiteUrl: divSetting?.divisionWebsite || DEFAULT_WEBSITE_URL,
            logoUrl: divSetting?.logoUrl || undefined,
          };

          const { data, error } = await emailClient({
            to: client.email,
            subject: `Overdue Payment Notice from ${divisionName || 'Playhouse Media Group'}`,
            react: React.createElement(OutstandingReminderEmail, emailProps),
            replyTo: DEFAULT_REPLY_TO,
            idempotencyKey,
          });

          if (currentUserId) {
            await db
              .insert(emailAuditLog)
              .values({
                resendEmailId: data?.id ?? null,
                emailType: 'overdue_reminder',
                recipientEmail: client.email,
                subject: `Overdue Payment Notice from ${divisionName || 'Playhouse Media Group'}`,
                clientId: client.id,
                divisionId: division.id,
                sentBy: currentUserId,
                status: error ? 'failed' : 'success',
                errorMessage: error?.message ?? null,
                idempotencyKey,
                customizationDetails: {
                  runType: 'overdue_only',
                  overdueInvoicesCount: overdueInvoices.length,
                  totalOverdue,
                },
              })
              .onConflictDoNothing();
          }

          if (error) {
            errors.push(`${client.name}: ${error.message}`);
          } else {
            generatedCount++;
          }

          continue;
        }

        const totalOutstanding = outstandingInvoices.reduce((sum, inv) => sum + inv.outstanding, 0);

        if (totalOutstanding <= 0) {
          skippedZeroBalance++;
          continue;
        }

        const idempotencyKey = `auto-statement/${effectiveRunType}/${division.id}/${client.id}/${todayStr}`;

        const [existingAudit] = await db
          .select({ id: emailAuditLog.id, status: emailAuditLog.status })
          .from(emailAuditLog)
          .where(eq(emailAuditLog.idempotencyKey, idempotencyKey))
          .limit(1);

        if (existingAudit?.status === 'success') {
          generatedCount++;
          continue;
        }

        if (effectiveRunType === 'retainer_cycle') {
          const [alreadySentToday] = await db
            .select({ id: emailAuditLog.id })
            .from(emailAuditLog)
            .where(
              and(
                eq(emailAuditLog.clientId, client.id),
                eq(emailAuditLog.divisionId, division.id),
                eq(emailAuditLog.status, 'success'),
                sql`timezone('Africa/Johannesburg', ${emailAuditLog.createdAt})::date = ${todayStr}::date`,
                sql`${emailAuditLog.customizationDetails}->>'hasStatementAttached' = 'true'`,
              ),
            )
            .limit(1);

          if (alreadySentToday) {
            skippedZeroBalance++;
            continue;
          }
        }

        const carriedForward = outstandingInvoices
          .filter((inv) => inv.invoiceDate < currentMonthStart)
          .reduce((sum, inv) => sum + inv.outstanding, 0);

        const currentPeriodCharges = outstandingInvoices
          .filter((inv) => inv.invoiceDate >= currentMonthStart)
          .reduce((sum, inv) => sum + inv.outstanding, 0);

        const [recentPayments] = await db
          .select({ sum: sql<string>`coalesce(sum(${income.amount}), 0)` })
          .from(income)
          .where(
            and(
              eq(income.clientId, client.id),
              eq(income.divisionId, division.id),
              sql`${income.date} >= ${currentMonthStart}::date AND ${income.date} <= ${todayStr}::date`,
              sql`${income.description} NOT LIKE 'Credit applied to%'`,
            ),
          );
        const paymentsInPeriod = parseFloat(recentPayments?.sum ?? '0');

        const statementPdf = await generateBillingPdf('statement', client.id, {
          statementType: 'outstanding',
          divisionId: division.id,
        });
        if (!statementPdf) {
          errors.push(`Failed to generate statement PDF for ${client.name}`);
          continue;
        }

        const apiKey = resolveResendApiKey(divisionName);
        const defaultFrom = resolveDefaultFromEmail(divisionName);
        const fromName = resolveDivisionSenderName(divisionName);
        const fromEmail = resolveFromEmail(divSetting?.divisionWebsite, defaultFrom);

        const emailClient = createEmailClient({
          apiKey,
          from: `${fromName} <${fromEmail}>`,
          adminEmail: fromEmail,
        });

        const now = new Date(todayStr);
        const periodStart = new Date(now.getFullYear(), now.getMonth(), 1);
        const periodEnd = new Date(now.getFullYear(), now.getMonth() + 1, 0);
        const periodLabel = `${fmtDate(periodStart.toISOString().split('T')[0])} - ${fmtDate(periodEnd.toISOString().split('T')[0])}`;

        const portalUrl = `${getPortalBaseUrl()}/statement`;

        const invoicesList = outstandingInvoices.map((inv) => ({
          documentNumber: inv.documentNumber,
          invoiceDate: fmtDate(inv.invoiceDate),
          outstanding: formatZAR(inv.outstanding),
        }));

        const isRetainerRun = effectiveRunType === 'retainer_cycle';
        const subject = isRetainerRun
          ? `Monthly Account Statement from ${divisionName || 'Playhouse Media Group'}`
          : `Month-End Account Statement & Payment Due Notice from ${divisionName || 'Playhouse Media Group'}`;

        const personalMessage = isRetainerRun
          ? 'Here is your monthly account statement summarizing current month charges and your carried-forward balance.'
          : 'This is a gentle courtesy reminder that your account balance for this month is due today. If you have already scheduled this payment or sent proof of payment, thank you and please disregard this note.';

        const emailProps = {
          clientName: client.businessName || client.name,
          statementDate: fmtDate(todayStr),
          period: periodLabel,
          totalAmountDue: formatZAR(totalOutstanding),
          openingBalance: carriedForward > 0 ? formatZAR(carriedForward) : undefined,
          currentCharges: currentPeriodCharges > 0 ? formatZAR(currentPeriodCharges) : undefined,
          paymentsReceived: paymentsInPeriod > 0 ? formatZAR(paymentsInPeriod) : undefined,
          invoicesList,
          companyName: divisionName || 'Playhouse Media Group',
          primaryColor: '#1d4ed8',
          websiteUrl: divSetting?.divisionWebsite || DEFAULT_WEBSITE_URL,
          logoUrl: divSetting?.logoUrl || undefined,
          portalUrl,
          personalMessage,
          bankDetails: divSetting
            ? {
                bankName: divSetting.bankName || '',
                accountName: divSetting.bankAccountName || '',
                accountNumber: divSetting.bankAccountNumber || '',
                branchCode: divSetting.bankBranchCode || '',
              }
            : undefined,
        };

        const clientCleanName = (client.businessName || client.name).replace(/[^a-zA-Z0-9]/g, '_');
        const attachments = [
          {
            filename: `Statement-${clientCleanName}-${todayStr}.pdf`,
            content: statementPdf.buffer,
          },
        ];

        const { data, error } = await emailClient({
          to: client.email,
          subject,
          react: React.createElement(StatementDeliveryEmail, emailProps),
          replyTo: DEFAULT_REPLY_TO,
          attachments,
          idempotencyKey,
        });

        if (currentUserId) {
          await db
            .insert(emailAuditLog)
            .values({
              resendEmailId: data?.id ?? null,
              emailType: 'custom',
              recipientEmail: client.email,
              subject,
              clientId: client.id,
              divisionId: division.id,
              sentBy: currentUserId,
              status: error ? 'failed' : 'success',
              errorMessage: error?.message ?? null,
              idempotencyKey,
              customizationDetails: {
                type: 'statement',
                runType: effectiveRunType,
                totalOutstanding,
                carriedForward,
                currentPeriodCharges,
                paymentsInPeriod,
              },
            })
            .onConflictDoNothing();
        }

        if (error) {
          errors.push(`${client.name}: ${error.message}`);
        } else {
          generatedCount++;
        }
      }
    }

    return {
      success: errors.length === 0,
      runType: effectiveRunType,
      generatedCount,
      skippedZeroBalance,
      errors: errors.length > 0 ? errors : undefined,
    };
  } catch (err) {
    console.error('Failed to trigger automated statements run:', err);
    return { success: false, error: 'Failed to trigger automated statements run.' };
  }
}

export async function runBillingDigestInternal(
  asOfDate?: string,
  options?: { force?: boolean; sentByUserId?: string },
): Promise<BillingDigestResult> {
  try {
    const db = getDb();
    const todayStr = asOfDate || getSASTToday();
    const idempotencyKey = `billing-digest/${todayStr}`;

    if (!options?.force) {
      const [existingAudit] = await db
        .select({ id: emailAuditLog.id, status: emailAuditLog.status })
        .from(emailAuditLog)
        .where(
          and(
            eq(emailAuditLog.idempotencyKey, idempotencyKey),
            eq(emailAuditLog.status, 'success'),
          ),
        )
        .limit(1);

      if (existingAudit) {
        return {
          success: true,
          message: `Digest for ${todayStr} already sent successfully today. Use force: true to re-send.`,
          dispatchesCount: 0,
          skippedCount: 0,
          errorsCount: 0,
        };
      }
    }

    const todayAuditRows = await db
      .select({
        id: emailAuditLog.id,
        resendEmailId: emailAuditLog.resendEmailId,
        emailType: emailAuditLog.emailType,
        recipientEmail: emailAuditLog.recipientEmail,
        subject: emailAuditLog.subject,
        status: emailAuditLog.status,
        errorMessage: emailAuditLog.errorMessage,
        customizationDetails: emailAuditLog.customizationDetails,
        createdAt: emailAuditLog.createdAt,
        clientId: emailAuditLog.clientId,
        divisionId: emailAuditLog.divisionId,
        clientName: clients.name,
        clientBusinessName: clients.businessName,
        divisionName: divisions.name,
      })
      .from(emailAuditLog)
      .leftJoin(clients, eq(emailAuditLog.clientId, clients.id))
      .leftJoin(divisions, eq(emailAuditLog.divisionId, divisions.id))
      .where(
        and(
          sql`timezone('Africa/Johannesburg', ${emailAuditLog.createdAt}) >= (${todayStr}::date - interval '1 day')`,
          sql`coalesce(${emailAuditLog.customizationDetails}->>'subType', '') != 'billing_digest'`,
          sql`${emailAuditLog.idempotencyKey} NOT LIKE 'billing-digest/%'`,
        ),
      )
      .orderBy(desc(emailAuditLog.createdAt));

    const todayInvoices = await db
      .select({
        id: invoices.id,
        documentNumber: invoices.documentNumber,
        invoiceDate: invoices.invoiceDate,
        dueDate: invoices.dueDate,
        total: invoices.total,
        status: invoices.status,
        clientName: clients.name,
        clientBusinessName: clients.businessName,
        divisionName: divisions.name,
      })
      .from(invoices)
      .leftJoin(clients, eq(invoices.clientId, clients.id))
      .leftJoin(divisions, eq(invoices.divisionId, divisions.id))
      .where(
        sql`timezone('Africa/Johannesburg', ${invoices.createdAt}) >= (${todayStr}::date - interval '1 day')`,
      );

    const dispatches: BillingDigestDispatchItem[] = [];
    let runningBalanceSum = 0;
    let statementsSentCount = 0;
    let errorsCount = 0;

    for (const log of todayAuditRows) {
      const details = log.customizationDetails as Record<string, any> | null;
      const clientDisplayName = log.clientBusinessName || log.clientName || 'Direct Recipient';
      const divDisplayName = log.divisionName || 'Playhouse Media Group';

      let dispatchType = 'Billing Communication';
      let amountFormatted = 'R 0.00';
      let extraDetail = '';

      if (
        log.emailType === 'custom' ||
        details?.type === 'statement' ||
        log.subject?.toLowerCase().includes('statement')
      ) {
        dispatchType =
          details?.runType === 'retainer_cycle'
            ? 'Retainer Statement (PDF)'
            : 'Account Statement (PDF)';
        statementsSentCount++;
        const totalOut = Number(details?.totalOutstanding ?? 0);
        if (totalOut > 0) {
          runningBalanceSum += totalOut;
          amountFormatted = formatZAR(totalOut);
          const cf = Number(details?.carriedForward ?? 0);
          const cur = Number(details?.currentPeriodCharges ?? 0);
          const rec = Number(details?.paymentsInPeriod ?? 0);
          if (cf > 0 || cur > 0 || rec > 0) {
            extraDetail = `Carried forward: R ${cf.toLocaleString('en-ZA', { minimumFractionDigits: 2 })} | Invoices: R ${cur.toLocaleString('en-ZA', { minimumFractionDigits: 2 })} | Payments: -R ${rec.toLocaleString('en-ZA', { minimumFractionDigits: 2 })}`;
          }
        }
      } else if (log.emailType === 'invoice' || log.subject?.toLowerCase().includes('invoice')) {
        dispatchType = 'Invoice Delivery';
        const invTotal = Number(details?.total ?? 0);
        if (invTotal > 0) {
          runningBalanceSum += invTotal;
          amountFormatted = formatZAR(invTotal);
        }
        if (details?.documentNumber) {
          extraDetail = `Doc: ${details.documentNumber}`;
        }
      } else if (
        log.emailType === 'overdue_reminder' ||
        log.subject?.toLowerCase().includes('overdue')
      ) {
        dispatchType = 'Overdue Notice';
        const ovTotal = Number(details?.totalOverdue ?? 0);
        if (ovTotal > 0) {
          runningBalanceSum += ovTotal;
          amountFormatted = formatZAR(ovTotal);
        }
      } else {
        dispatchType = log.subject || 'Billing Notice';
      }

      if (log.status === 'failed') {
        errorsCount++;
      }

      dispatches.push({
        divisionName: divDisplayName,
        clientName: clientDisplayName,
        recipientEmail: log.recipientEmail,
        dispatchType,
        amount: amountFormatted,
        status: log.status === 'failed' ? 'failed' : 'delivered',
        resendEmailId: log.resendEmailId,
        errorMessage: log.errorMessage,
        details: extraDetail || undefined,
      });
    }

    if (!options?.force && dispatches.length === 0 && errorsCount === 0) {
      return {
        success: true,
        message: `No billing emails dispatched or errors logged on ${todayStr} or prior day. Digest notification skipped to avoid inbox clutter.`,
        dispatchesCount: 0,
        skippedCount: 0,
        errorsCount: 0,
        resendEmailId: null,
      };
    }

    const skippedClients: BillingDigestSkippedItem[] = [];
    const todayDayNum = parseInt(todayStr.slice(8, 10), 10);
    const isEndOfMonthToday = todayStr === getEndOfMonth(todayStr);
    const isSweepDay = todayDayNum === 26 || isEndOfMonthToday || todayDayNum === 8;

    const hasAutomatedSweepToday =
      isSweepDay ||
      todayAuditRows.some(
        (r) =>
          r.emailType === 'custom' ||
          (r.customizationDetails as any)?.runType ||
          r.subject?.toLowerCase().includes('statement'),
      );

    if (hasAutomatedSweepToday) {
      const allActiveClients = await db
        .select({
          id: clients.id,
          name: clients.name,
          businessName: clients.businessName,
          email: clients.email,
          isRetainer: clients.isRetainer,
          excludeFromAutoStatements: clients.excludeFromAutoStatements,
          divisionName: divisions.name,
        })
        .from(clients)
        .leftJoin(divisions, eq(clients.divisionId, divisions.id))
        .where(eq(clients.isActive, true));

      const dispatchedClientEmails = new Set(
        todayAuditRows.map((r) => r.recipientEmail?.toLowerCase()).filter(Boolean),
      );

      for (const c of allActiveClients) {
        if (c.email && dispatchedClientEmails.has(c.email.toLowerCase())) {
          continue;
        }

        if (c.excludeFromAutoStatements) {
          skippedClients.push({
            divisionName: c.divisionName || 'Playhouse Media Group',
            clientName: c.businessName || c.name,
            recipientEmail: c.email || undefined,
            reason: 'Excluded: excludeFromAutoStatements is enabled',
          });
          continue;
        }

        if (todayDayNum === 26 && !c.isRetainer) {
          continue;
        }

        const clientInvoices = await db
          .select({
            total: invoices.total,
            writeOffAmount: invoices.writeOffAmount,
            allocatedAmount: sql<string>`(
              COALESCE((SELECT SUM(amount) FROM payment_allocations WHERE invoice_id = invoices.id), 0)
              +
              COALESCE((SELECT SUM(amount) FROM credit_applications WHERE invoice_id = invoices.id), 0)
            )::text`,
          })
          .from(invoices)
          .where(
            and(
              eq(invoices.clientId, c.id),
              sql`${invoices.status} IN ('issued', 'partially_paid', 'overdue')`,
            ),
          );

        const totalOutstanding = clientInvoices.reduce((sum, inv) => {
          const tot = parseFloat(inv.total || '0');
          const alloc = parseFloat(inv.allocatedAmount || '0');
          const wo = parseFloat(inv.writeOffAmount || '0');
          return sum + Math.max(0, tot - alloc - wo);
        }, 0);

        if (totalOutstanding <= 0) {
          skippedClients.push({
            divisionName: c.divisionName || 'Playhouse Media Group',
            clientName: c.businessName || c.name,
            recipientEmail: c.email || undefined,
            reason: 'Skipped: Account balance is R 0.00',
          });
        }
      }
    }

    const upcomingEvents: BillingDigestUpcomingItem[] = [];

    if (todayDayNum < 26) {
      const [yearStr, monthStr] = todayStr.split('-');
      upcomingEvents.push({
        date: fmtDate(`${yearStr}-${monthStr}-26`),
        description: 'Retainer Monthly Statement Sweep (all active retainer accounts)',
      });
    } else if (!isEndOfMonthToday) {
      upcomingEvents.push({
        date: fmtDate(getEndOfMonth(todayStr)),
        description: 'Month-End Payment Due Courtesy Notice (accounts with balance > R 0)',
      });
    }

    const next14DaysDate = new Date(Date.now() + 14 * 24 * 60 * 60 * 1000)
      .toISOString()
      .slice(0, 10);

    const upcomingRecurringSchedules = await db
      .select({
        id: recurringInvoices.id,
        nextRunDate: recurringInvoices.nextRunDate,
        total: recurringInvoices.total,
        clientName: clients.name,
        clientBusinessName: clients.businessName,
      })
      .from(recurringInvoices)
      .leftJoin(clients, eq(recurringInvoices.clientId, clients.id))
      .where(
        and(
          eq(recurringInvoices.status, 'active'),
          sql`${recurringInvoices.nextRunDate} >= ${todayStr}::date`,
          sql`${recurringInvoices.nextRunDate} <= ${next14DaysDate}::date`,
        ),
      )
      .orderBy(asc(recurringInvoices.nextRunDate))
      .limit(3);

    for (const rec of upcomingRecurringSchedules) {
      if (!rec.nextRunDate) continue;
      const recDate =
        typeof rec.nextRunDate === 'string'
          ? rec.nextRunDate.slice(0, 10)
          : new Date(rec.nextRunDate).toISOString().slice(0, 10);
      upcomingEvents.push({
        date: fmtDate(recDate),
        description: `Recurring billing for ${rec.clientBusinessName || rec.clientName} (${formatZAR(rec.total)})`,
      });
    }

    const pmgApiKey = resolveResendApiKey('Playhouse Media Group');
    const pmgFrom = resolveDefaultFromEmail('Playhouse Media Group');

    const emailClient = createEmailClient({
      apiKey: pmgApiKey,
      from: `PMG Hub Automation <${pmgFrom}>`,
      adminEmail: PRIMARY_DIGEST_EMAIL,
    });

    const runDateFormatted = fmtDate(todayStr);
    const subject = `[Billing Digest] ${runDateFormatted} — Daily Maintenance & Activity Summary (${dispatches.length} Dispatched, ${errorsCount} Errors)`;

    const digestProps = {
      runDate: runDateFormatted,
      runTime: '17:00 SAST',
      totalStatementsSent: statementsSentCount,
      totalInvoicesIssued: todayInvoices.length,
      totalBalanceCommunicated: formatZAR(runningBalanceSum),
      totalSkipped: skippedClients.length,
      totalErrors: errorsCount,
      dispatches,
      skippedClients,
      upcomingEvents,
      dashboardUrl: 'https://admin.playhousemedia.co.za/finance/recurring',
      companyName: 'Playhouse Media Group',
      primaryColor: '#1d4ed8',
      websiteUrl: 'https://playhousemedia.co.za',
    };

    const { data, error } = await emailClient({
      to: PRIMARY_DIGEST_EMAIL,
      cc: [SECONDARY_DIGEST_CC],
      subject,
      react: React.createElement(BillingDigestEmail, digestProps),
      idempotencyKey,
    });

    if (error) {
      console.error('[BILLING:DIGEST] Failed to send digest email:', error.message);
    }

    let sentByUserId = options?.sentByUserId;
    if (!sentByUserId) {
      const [adminUser] = await db.select({ id: user.id }).from(user).limit(1);
      sentByUserId = adminUser?.id;
    }

    if (sentByUserId) {
      await db
        .insert(emailAuditLog)
        .values({
          resendEmailId: data?.id ?? null,
          emailType: 'custom',
          recipientEmail: PRIMARY_DIGEST_EMAIL,
          subject,
          sentBy: sentByUserId,
          status: error ? 'failed' : 'success',
          errorMessage: error?.message ?? null,
          idempotencyKey,
          customizationDetails: {
            subType: 'billing_digest',
            runDate: todayStr,
            dispatchesCount: dispatches.length,
            skippedCount: skippedClients.length,
            errorsCount,
            totalBalanceCommunicated: runningBalanceSum,
            secondaryCc: SECONDARY_DIGEST_CC,
          },
        })
        .onConflictDoNothing();
    }

    return {
      success: !error,
      resendEmailId: data?.id ?? null,
      error: error?.message,
      dispatchesCount: dispatches.length,
      skippedCount: skippedClients.length,
      errorsCount,
    };
  } catch (err: unknown) {
    console.error('[BILLING:DIGEST] Error generating digest:', err);
    return {
      success: false,
      error: 'Failed to generate billing digest.',
      dispatchesCount: 0,
      skippedCount: 0,
      errorsCount: 0,
    };
  }
}

export async function runAutoClosePreviousMonthInternal(): Promise<{
  closed: string[];
  skipped: Array<{ period: string; blockers: string[] }>;
}> {
  return executeAutoClosePreviousMonth();
}

export async function runExpireCreditNotesInternal(): Promise<{
  expired?: number;
  error?: string;
}> {
  try {
    const db = getDb();
    const now = new Date();

    const expiredNotes = await db
      .select()
      .from(creditNotes)
      .where(
        and(
          sql`${creditNotes.status} IN ('active', 'partially_applied')`,
          sql`${creditNotes.amountRemaining} > 0`,
          sql`${creditNotes.expiresAt} < ${now}`,
        ),
      );

    let count = 0;
    for (const note of expiredNotes) {
      await db
        .update(creditNotes)
        .set({
          status: 'expired',
          updatedAt: now,
        })
        .where(eq(creditNotes.id, note.id));
      count++;
    }

    return { expired: count };
  } catch (err) {
    console.error('Failed to expire credit notes:', err);
    return { error: 'Failed to expire credit notes.' };
  }
}
