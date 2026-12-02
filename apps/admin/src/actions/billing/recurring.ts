'use server';

import * as React from 'react';
import { revalidatePath } from 'next/cache';
import {
  getDb,
  user,
  recurringInvoices,
  recurringLineItems,
  recurringExpenses,
  invoices,
  billingLineItems,
  expenses,
  clients,
  divisions,
  divisionBillingSettings,
  emailAuditLog,
  eq,
  ne,
  and,
  sql,
  getNextDocumentNumber,
  addDays,
  getRecurringInvoiceById,
  type RecurringInvoiceDetail,
} from '@pmg/db';
import {
  createEmailClient,
  InvoiceDeliveryEmail,
  DEFAULT_REPLY_TO,
  DEFAULT_WEBSITE_URL,
  resolveDivisionSenderName,
  resolveFromEmail,
  resolveResendApiKey,
  resolveDefaultFromEmail,
} from '@pmg/emails';
import { getSessionOrRedirect } from '@/lib/auth';
import { hasSessionRole } from '@/lib/roles';
import { postExpenseJournalEntry } from '@/lib/accounting/posting';
import { fmtDate, getSASTParts, getSASTToday } from '@/lib/format';
import { getPortalBaseUrl } from '@/lib/portal-url';
import { generateBillingPdf } from '@/lib/server-billing-pdf';
import { isPeriodClosed, getMinAllowedDate, getMinDateErrorMessage } from '@/lib/date-rules';
import { advanceNextRunDate } from '@/lib/recurring-schedule';
import { runRecurringBillingInternal, type RecurringFrequency } from '@/lib/cron/internal-runners';

export type { RecurringFrequency };

export interface CreateRecurringInvoiceInput {
  divisionId: string;
  clientId: string;
  reference?: string | null;
  /** Billing frequency cadence */
  frequency?: RecurringFrequency;
  /** Explicit next/first invoice date ("YYYY-MM-DD"). Defaults to the 26th
   *  of this month (or next month, if the 26th has passed) when omitted. */
  nextRunDate?: string | null;
  /** Once the next scheduled invoice date would fall on or after this date,
   *  the schedule auto-pauses instead of generating another invoice. */
  endDate?: string | null;
  dueDaysOffset?: number; // default 5 (due EOM)
  autoSendEmail?: boolean;
  notes?: string | null;
  terms?: string | null;
  vatEnabled?: boolean;
  discountType?: 'percent' | 'amount' | null;
  discountValue?: number | null;
  lineItems: {
    itemId?: string | null;
    description: string;
    quantity: number;
    unitPrice: number;
    discountType?: 'percent' | 'amount' | null;
    discountValue?: number | null;
  }[];
}

function calcTotals(
  lineItems: {
    quantity: number;
    unitPrice: number;
    discountType?: 'percent' | 'amount' | null;
    discountValue?: number | null;
  }[],
  vatEnabled?: boolean,
  discountType?: 'percent' | 'amount' | null,
  discountValue?: number | null,
) {
  let subtotalCents = 0;
  for (const item of lineItems) {
    const rawTotal = item.quantity * item.unitPrice;
    const itemDiscountVal = item.discountValue ?? 0;
    const itemDiscountAmount =
      item.discountType === 'percent'
        ? rawTotal * (itemDiscountVal / 100)
        : item.discountType === 'amount'
          ? Math.min(itemDiscountVal, rawTotal)
          : 0;
    subtotalCents += Math.round((rawTotal - itemDiscountAmount) * 100);
  }
  const subtotal = subtotalCents / 100;

  const discountVal = discountValue ?? 0;
  const rawDiscount =
    discountType === 'percent'
      ? subtotal * (discountVal / 100)
      : discountType === 'amount'
        ? Math.min(discountVal, subtotal)
        : 0;
  const discountCents = Math.min(subtotalCents, Math.max(0, Math.round(rawDiscount * 100)));
  const discountAmount = discountCents / 100;

  const vatBaseCents = subtotalCents - discountCents;
  const vatCents = vatEnabled ? Math.round(vatBaseCents * 0.15) : 0;
  const vatAmount = vatCents / 100;
  const total = (vatBaseCents + vatCents) / 100;

  return { subtotal, discountAmount, vatAmount, total };
}

function formatMoney(amount: string) {
  return `R ${Number(amount).toLocaleString('en-ZA', { minimumFractionDigits: 2 })}`;
}

/**
 * Emails a freshly generated recurring invoice to the client, with a copy of
 * their current outstanding statement (which includes this invoice, since it
 * has already been committed by the time this runs) attached alongside it.
 * Best-effort: failures are returned as an error string rather than thrown,
 * so a delivery failure never rolls back the invoice that was already issued.
 */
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

/** Extracts the day-of-month from an ISO date string, clamped to 1-28 so it
 *  stays valid across every month when the cadence is later advanced. */
function dayOfMonthClamped(dateStr: string): number {
  const day = Number(dateStr.slice(8, 10));
  return Math.min(Math.max(1, day || 26), 28);
}

function calculateInitialNextRunDate(cycleDay = 26): string {
  const { year, month, day } = getSASTParts();
  let targetYear = year;
  let targetMonth = month;

  // If we already passed cycleDay this month, schedule for next month.
  // A schedule created ON the cycle day itself stays in the current month so
  // it is picked up by today's billing run.
  if (day > cycleDay) {
    targetMonth += 1;
    if (targetMonth > 11) {
      targetMonth = 0;
      targetYear += 1;
    }
  }

  const maxDays = new Date(Date.UTC(targetYear, targetMonth + 1, 0)).getUTCDate();
  const safeDay = Math.min(Math.max(1, cycleDay), maxDays);
  const d = new Date(Date.UTC(targetYear, targetMonth, safeDay));
  return d.toISOString().slice(0, 10);
}

// ── Inbound Recurring Invoices Actions ─────────────────────────────────────────

export async function createRecurringInvoice(
  data: CreateRecurringInvoiceInput,
): Promise<{ error?: string; id?: string }> {
  const session = await getSessionOrRedirect();
  if (!hasSessionRole(session, 'admin')) {
    return { error: 'Unauthorized: Admin role required.' };
  }

  try {
    const db = getDb();

    if (!data.clientId) return { error: 'Client is required.' };
    if (!data.divisionId) return { error: 'Division is required.' };
    if (!data.lineItems || data.lineItems.length === 0)
      return { error: 'At least one line item is required.' };

    if (data.vatEnabled) {
      const { getOrganisationSettings } = await import('@pmg/db');
      const orgSettings = await getOrganisationSettings();
      if (!orgSettings?.vatNumber?.trim()) {
        return {
          error:
            'VAT cannot be enabled: No registered VAT number is configured in Organisation Settings.',
        };
      }
    }

    const { subtotal, discountAmount, vatAmount, total } = calcTotals(
      data.lineItems,
      data.vatEnabled,
      data.discountType,
      data.discountValue,
    );

    const frequency = data.frequency || 'monthly';
    const explicitNextRunDate = data.nextRunDate?.trim() || null;
    const billingCycleDay = explicitNextRunDate ? dayOfMonthClamped(explicitNextRunDate) : 26;
    const nextRunDate = explicitNextRunDate ?? calculateInitialNextRunDate(billingCycleDay);
    const endDate = data.endDate?.trim() || null;

    if (endDate && endDate < nextRunDate) {
      return { error: 'End date cannot be before the next invoice date.' };
    }

    const [inserted] = await db
      .insert(recurringInvoices)
      .values({
        divisionId: data.divisionId,
        clientId: data.clientId,
        reference: data.reference ?? null,
        status: 'active',
        frequency,
        billingCycleDay,
        dueDaysOffset: data.dueDaysOffset ?? 6,
        autoSendEmail: data.autoSendEmail ?? true,
        subtotal: String(subtotal.toFixed(2)),
        discountType: data.discountType ?? null,
        discountValue: data.discountValue != null ? String(data.discountValue) : null,
        discountAmount: String(discountAmount.toFixed(2)),
        vatEnabled: data.vatEnabled ?? false,
        vatAmount: String(vatAmount.toFixed(2)),
        total: String(total.toFixed(2)),
        notes: data.notes ?? null,
        terms: data.terms ?? null,
        nextRunDate,
        endDate,
        createdBy: session.user.id,
      })
      .returning({ id: recurringInvoices.id });

    if (!inserted) return { error: 'Failed to create recurring invoice schedule.' };

    await db.insert(recurringLineItems).values(
      data.lineItems.map((item, i) => {
        const rawTotal = item.quantity * item.unitPrice;
        const itemDiscountVal = item.discountValue ?? 0;
        const itemDiscountAmount =
          item.discountType === 'percent'
            ? rawTotal * (itemDiscountVal / 100)
            : item.discountType === 'amount'
              ? Math.min(itemDiscountVal, rawTotal)
              : 0;

        return {
          recurringInvoiceId: inserted.id,
          sortOrder: i,
          itemId: item.itemId ?? null,
          description: item.description,
          quantity: String(item.quantity),
          unitPrice: String(item.unitPrice.toFixed(2)),
          discountType: item.discountType ?? null,
          discountValue: item.discountValue != null ? String(item.discountValue) : null,
          discountAmount: String(itemDiscountAmount.toFixed(2)),
          vatRate: '0',
          lineTotal: String((rawTotal - itemDiscountAmount).toFixed(2)),
        };
      }),
    );

    revalidatePath('/finance/recurring');
    return { id: inserted.id };
  } catch (err) {
    console.error('Failed to create recurring invoice:', err);
    return { error: 'Failed to create recurring schedule.' };
  }
}

export async function getRecurringInvoiceDetail(
  id: string,
): Promise<{ error?: string; data?: RecurringInvoiceDetail }> {
  try {
    await getSessionOrRedirect();
    const detail = await getRecurringInvoiceById(id);
    if (!detail) return { error: 'Recurring schedule not found.' };
    return { data: detail };
  } catch (err) {
    console.error('Failed to load recurring invoice:', err);
    return { error: 'Failed to load recurring schedule.' };
  }
}

export interface UpdateRecurringInvoiceInput {
  divisionId: string;
  clientId: string;
  reference?: string | null;
  /** Billing frequency cadence */
  frequency?: RecurringFrequency;
  /** Explicit next invoice date ("YYYY-MM-DD"). Keeps the schedule's
   *  current next-run date when omitted. */
  nextRunDate?: string | null;
  /** Once the next scheduled invoice date would fall on or after this date,
   *  the schedule auto-pauses instead of generating another invoice. */
  endDate?: string | null;
  dueDaysOffset?: number;
  autoSendEmail?: boolean;
  notes?: string | null;
  terms?: string | null;
  vatEnabled?: boolean;
  discountType?: 'percent' | 'amount' | null;
  discountValue?: number | null;
  lineItems: {
    itemId?: string | null;
    description: string;
    quantity: number;
    unitPrice: number;
    discountType?: 'percent' | 'amount' | null;
    discountValue?: number | null;
  }[];
}

export async function updateRecurringInvoice(
  id: string,
  data: UpdateRecurringInvoiceInput,
): Promise<{ error?: string }> {
  const session = await getSessionOrRedirect();
  if (!hasSessionRole(session, 'admin')) {
    return { error: 'Unauthorized: Admin role required.' };
  }

  try {
    const db = getDb();

    if (!data.clientId) return { error: 'Client is required.' };
    if (!data.divisionId) return { error: 'Division is required.' };
    if (!data.lineItems || data.lineItems.length === 0)
      return { error: 'At least one line item is required.' };

    const [existing] = await db
      .select({ nextRunDate: recurringInvoices.nextRunDate })
      .from(recurringInvoices)
      .where(eq(recurringInvoices.id, id))
      .limit(1);
    if (!existing) return { error: 'Recurring schedule not found.' };

    if (data.vatEnabled) {
      const { getOrganisationSettings } = await import('@pmg/db');
      const orgSettings = await getOrganisationSettings();
      if (!orgSettings?.vatNumber?.trim()) {
        return {
          error:
            'VAT cannot be enabled: No registered VAT number is configured in Organisation Settings.',
        };
      }
    }

    const { subtotal, discountAmount, vatAmount, total } = calcTotals(
      data.lineItems,
      data.vatEnabled,
      data.discountType,
      data.discountValue,
    );

    const frequency = data.frequency || 'monthly';
    const nextRunDate = data.nextRunDate?.trim() || existing.nextRunDate;
    const billingCycleDay = dayOfMonthClamped(nextRunDate);
    const endDate = data.endDate?.trim() || null;

    if (endDate && endDate < nextRunDate) {
      return { error: 'End date cannot be before the next invoice date.' };
    }

    await db.transaction(async (tx) => {
      await tx
        .update(recurringInvoices)
        .set({
          divisionId: data.divisionId,
          clientId: data.clientId,
          reference: data.reference ?? null,
          frequency,
          billingCycleDay,
          nextRunDate,
          endDate,
          dueDaysOffset: data.dueDaysOffset ?? 6,
          autoSendEmail: data.autoSendEmail ?? true,
          subtotal: String(subtotal.toFixed(2)),
          discountType: data.discountType ?? null,
          discountValue: data.discountValue != null ? String(data.discountValue) : null,
          discountAmount: String(discountAmount.toFixed(2)),
          vatEnabled: data.vatEnabled ?? false,
          vatAmount: String(vatAmount.toFixed(2)),
          total: String(total.toFixed(2)),
          notes: data.notes ?? null,
          terms: data.terms ?? null,
          updatedAt: new Date(),
        })
        .where(eq(recurringInvoices.id, id));

      await tx.delete(recurringLineItems).where(eq(recurringLineItems.recurringInvoiceId, id));

      await tx.insert(recurringLineItems).values(
        data.lineItems.map((item, i) => {
          const rawTotal = item.quantity * item.unitPrice;
          const itemDiscountVal = item.discountValue ?? 0;
          const itemDiscountAmount =
            item.discountType === 'percent'
              ? rawTotal * (itemDiscountVal / 100)
              : item.discountType === 'amount'
                ? Math.min(itemDiscountVal, rawTotal)
                : 0;

          return {
            recurringInvoiceId: id,
            sortOrder: i,
            itemId: item.itemId ?? null,
            description: item.description,
            quantity: String(item.quantity),
            unitPrice: String(item.unitPrice.toFixed(2)),
            discountType: item.discountType ?? null,
            discountValue: item.discountValue != null ? String(item.discountValue) : null,
            discountAmount: String(itemDiscountAmount.toFixed(2)),
            vatRate: '0',
            lineTotal: String((rawTotal - itemDiscountAmount).toFixed(2)),
          };
        }),
      );
    });

    revalidatePath('/finance/recurring');
    return {};
  } catch (err) {
    console.error('Failed to update recurring invoice:', err);
    return { error: 'Failed to update recurring schedule.' };
  }
}

export async function deleteRecurringInvoice(id: string): Promise<{ error?: string }> {
  const session = await getSessionOrRedirect();
  if (!hasSessionRole(session, 'admin')) {
    return { error: 'Unauthorized: Admin role required.' };
  }

  try {
    const db = getDb();

    const [schedule] = await db
      .select({ lastRunDate: recurringInvoices.lastRunDate })
      .from(recurringInvoices)
      .where(eq(recurringInvoices.id, id))
      .limit(1);

    if (!schedule) return { error: 'Recurring schedule not found.' };

    if (schedule.lastRunDate) {
      return {
        error:
          'This schedule has already generated invoices and cannot be deleted. Cancel it instead to stop future billing.',
      };
    }

    await db.delete(recurringInvoices).where(eq(recurringInvoices.id, id));

    revalidatePath('/finance/recurring');
    return {};
  } catch (err) {
    console.error('Failed to delete recurring invoice:', err);
    return { error: 'Failed to delete recurring schedule.' };
  }
}

export async function setRecurringInvoiceStatus(
  id: string,
  status: 'active' | 'paused' | 'cancelled',
): Promise<{ error?: string }> {
  const session = await getSessionOrRedirect();
  if (!hasSessionRole(session, 'admin')) {
    return { error: 'Unauthorized: Admin role required.' };
  }

  try {
    const db = getDb();
    await db
      .update(recurringInvoices)
      .set({ status, updatedAt: new Date() })
      .where(eq(recurringInvoices.id, id));

    revalidatePath('/finance/recurring');
    return {};
  } catch {
    return { error: 'Failed to update schedule status.' };
  }
}

export async function triggerRecurringBillingRun(
  asOfDate?: string,
): Promise<{ error?: string; generatedCount?: number; emailFailureCount?: number }> {
  const session = await getSessionOrRedirect();
  if (!hasSessionRole(session, 'admin')) {
    return { error: 'Unauthorized: Admin role required.' };
  }

  const result = await runRecurringBillingInternal(asOfDate, { userId: session.user.id });

  if (!result.error) {
    try {
      revalidatePath('/billing/invoices');
      revalidatePath('/finance/recurring');
      revalidatePath('/accounting/journals');
      revalidatePath('/dashboard');
    } catch {
      // Ignore static generation / request store errors outside Next.js request context
    }
  }

  return result;
}

// ── Outbound Vendor Recurring Subscriptions Actions ───────────────────────────

export interface CreateRecurringExpenseInput {
  divisionId: string;
  vendorName: string;
  category: string;
  amount: number;
  frequency?: RecurringFrequency;
  billingCycleDay?: number;
  nextDueDate?: string | null;
  autoPost?: boolean;
  clientId?: string | null;
  notes?: string | null;
}

export interface UpdateRecurringExpenseInput {
  divisionId: string;
  vendorName: string;
  category: string;
  amount: number;
  frequency?: RecurringFrequency;
  billingCycleDay?: number;
  nextDueDate?: string | null;
  autoPost?: boolean;
  clientId?: string | null;
  notes?: string | null;
}

export async function createRecurringExpense(
  data: CreateRecurringExpenseInput,
): Promise<{ error?: string; id?: string }> {
  const session = await getSessionOrRedirect();
  if (!hasSessionRole(session, 'admin')) {
    return { error: 'Unauthorized: Admin role required.' };
  }

  try {
    const db = getDb();

    if (!data.vendorName?.trim()) return { error: 'Vendor name is required.' };
    if (!data.category) return { error: 'Category is required.' };
    if (data.amount <= 0) return { error: 'Amount must be greater than 0.' };

    const frequency = data.frequency || 'monthly';
    const nextDueDate =
      data.nextDueDate && /^\d{4}-\d{2}-\d{2}$/.test(data.nextDueDate)
        ? data.nextDueDate
        : calculateInitialNextRunDate(data.billingCycleDay ?? 1);
    const cycleDay = data.billingCycleDay ?? Number(nextDueDate.split('-')[2]) ?? 1;

    const [inserted] = await db
      .insert(recurringExpenses)
      .values({
        divisionId: data.divisionId,
        vendorName: data.vendorName.trim(),
        category: data.category,
        frequency,
        amount: String(data.amount.toFixed(2)),
        billingCycleDay: cycleDay,
        nextDueDate,
        autoPost: data.autoPost ?? false,
        clientId: data.clientId || null,
        notes: data.notes || null,
        status: 'active',
        createdBy: session.user.id,
      })
      .returning({ id: recurringExpenses.id });

    revalidatePath('/finance/recurring');
    return { id: inserted?.id };
  } catch (err) {
    console.error('Failed to create recurring expense:', err);
    return { error: 'Failed to create subscription.' };
  }
}

export async function updateRecurringExpense(
  id: string,
  data: UpdateRecurringExpenseInput,
): Promise<{ error?: string }> {
  const session = await getSessionOrRedirect();
  if (!hasSessionRole(session, 'admin')) {
    return { error: 'Unauthorized: Admin role required.' };
  }

  try {
    const db = getDb();

    if (!data.vendorName?.trim()) return { error: 'Vendor name is required.' };
    if (!data.category) return { error: 'Category is required.' };
    if (data.amount <= 0) return { error: 'Amount must be greater than 0.' };

    const frequency = data.frequency || 'monthly';
    const nextDueDate =
      data.nextDueDate && /^\d{4}-\d{2}-\d{2}$/.test(data.nextDueDate)
        ? data.nextDueDate
        : calculateInitialNextRunDate(data.billingCycleDay ?? 1);
    const cycleDay = data.billingCycleDay ?? Number(nextDueDate.split('-')[2]) ?? 1;

    await db
      .update(recurringExpenses)
      .set({
        divisionId: data.divisionId,
        vendorName: data.vendorName.trim(),
        category: data.category,
        frequency,
        amount: String(data.amount.toFixed(2)),
        billingCycleDay: cycleDay,
        nextDueDate,
        autoPost: data.autoPost ?? false,
        clientId: data.clientId || null,
        notes: data.notes || null,
        updatedAt: new Date(),
      })
      .where(eq(recurringExpenses.id, id));

    revalidatePath('/finance/recurring');
    return {};
  } catch (err) {
    console.error('Failed to update recurring expense:', err);
    return { error: 'Failed to update subscription.' };
  }
}

export async function deleteRecurringExpense(id: string): Promise<{ error?: string }> {
  const session = await getSessionOrRedirect();
  if (!hasSessionRole(session, 'admin')) {
    return { error: 'Unauthorized: Admin role required.' };
  }

  try {
    const db = getDb();

    await db.delete(recurringExpenses).where(eq(recurringExpenses.id, id));

    revalidatePath('/finance/recurring');
    return {};
  } catch (err) {
    console.error('Failed to delete recurring expense:', err);
    return { error: 'Failed to delete subscription.' };
  }
}

export async function getRecurringExpenseDetail(
  id: string,
): Promise<{ error?: string; data?: any }> {
  try {
    await getSessionOrRedirect();
    const db = getDb();
    const [row] = await db
      .select({
        id: recurringExpenses.id,
        divisionId: recurringExpenses.divisionId,
        vendorName: recurringExpenses.vendorName,
        category: recurringExpenses.category,
        frequency: recurringExpenses.frequency,
        amount: recurringExpenses.amount,
        billingCycleDay: recurringExpenses.billingCycleDay,
        nextDueDate: sql<string>`${recurringExpenses.nextDueDate}::text`,
        autoPost: recurringExpenses.autoPost,
        clientId: recurringExpenses.clientId,
        notes: recurringExpenses.notes,
        status: recurringExpenses.status,
      })
      .from(recurringExpenses)
      .where(eq(recurringExpenses.id, id))
      .limit(1);

    if (!row) return { error: 'Subscription not found.' };
    return { data: row };
  } catch (err) {
    return { error: 'Failed to load subscription detail.' };
  }
}

export async function setRecurringExpenseStatus(
  id: string,
  status: 'active' | 'paused' | 'cancelled',
): Promise<{ error?: string }> {
  const session = await getSessionOrRedirect();
  if (!hasSessionRole(session, 'admin')) {
    return { error: 'Unauthorized: Admin role required.' };
  }

  try {
    const db = getDb();
    await db
      .update(recurringExpenses)
      .set({ status, updatedAt: new Date() })
      .where(eq(recurringExpenses.id, id));

    revalidatePath('/finance/recurring');
    return {};
  } catch {
    return { error: 'Failed to update subscription status.' };
  }
}

export async function setRecurringExpenseAutoPost(
  id: string,
  autoPost: boolean,
): Promise<{ error?: string }> {
  const session = await getSessionOrRedirect();
  if (!hasSessionRole(session, 'admin')) {
    return { error: 'Unauthorized: Admin role required.' };
  }

  try {
    const db = getDb();
    if (autoPost) {
      const [sub] = await db
        .select({
          nextDueDate: sql<string>`${recurringExpenses.nextDueDate}::text`,
        })
        .from(recurringExpenses)
        .where(eq(recurringExpenses.id, id))
        .limit(1);

      if (!sub) {
        return { error: 'Subscription not found.' };
      }

      if (await isPeriodClosed(String(sub.nextDueDate).slice(0, 10))) {
        return {
          error:
            'Cannot enable auto-post while the next due date falls in a closed accounting period. Reschedule the next due date to an open period first.',
        };
      }
    }

    await db
      .update(recurringExpenses)
      .set({ autoPost, updatedAt: new Date() })
      .where(eq(recurringExpenses.id, id));

    revalidatePath('/finance/recurring');
    return {};
  } catch {
    return { error: 'Failed to update auto-post setting.' };
  }
}

/**
 * Marks a recurring vendor subscription as paid:
 * Creates an official row in `expenses`, posts `Dr 5020/5010 / Cr 1010 Bank`,
 * and advances the next due date by the subscription frequency.
 */
export async function markRecurringExpenseAsPaid(
  id: string,
  paymentDateOrOptions?:
    string | { paymentDate?: string; actualAmount?: number; expectedDueDate?: string },
): Promise<{ error?: string; expenseId?: string }> {
  const session = await getSessionOrRedirect();
  if (!hasSessionRole(session, 'admin')) {
    return { error: 'Unauthorized: Admin role required.' };
  }

  try {
    const db = getDb();
    const opts =
      typeof paymentDateOrOptions === 'string'
        ? { paymentDate: paymentDateOrOptions }
        : (paymentDateOrOptions ?? {});
    const date = opts.paymentDate || getSASTToday();

    if (await isPeriodClosed(date)) {
      const minDate = await getMinAllowedDate();
      return { error: getMinDateErrorMessage(minDate) };
    }

    const createdExpenseId = await db.transaction(async (tx) => {
      const [subscription] = await tx
        .select()
        .from(recurringExpenses)
        .where(eq(recurringExpenses.id, id))
        .for('update');

      if (!subscription) {
        throw new Error('Subscription not found.');
      }

      const currentDueDate = String(subscription.nextDueDate).slice(0, 10);
      if (opts.expectedDueDate) {
        const expectedDue = String(opts.expectedDueDate).slice(0, 10);
        if (currentDueDate !== expectedDue) {
          throw new Error(
            'This subscription occurrence has already been processed or rescheduled. Please refresh and try again.',
          );
        }
      }

      const marker = `[Auto: ${subscription.id}]`;
      const [existingAuto] = await tx
        .select({ id: expenses.id })
        .from(expenses)
        .where(
          and(
            eq(expenses.divisionId, subscription.divisionId),
            sql`${expenses.date} = ${currentDueDate}::date`,
            sql`${expenses.description} LIKE ${`%${marker}%`}`,
          ),
        )
        .limit(1);

      if (existingAuto) {
        throw new Error(
          'This subscription occurrence was already auto-posted. Please refresh to view the updated schedule.',
        );
      }

      const amountNum =
        opts.actualAmount != null && Number.isFinite(opts.actualAmount)
          ? opts.actualAmount
          : parseFloat(subscription.amount);
      if (!Number.isFinite(amountNum) || amountNum <= 0) {
        throw new Error('Payment amount must be greater than 0.');
      }
      const amountStr = amountNum.toFixed(2);
      const expenseDescription = subscription.notes?.trim()
        ? `${subscription.vendorName.trim()} — ${subscription.notes.trim()}`
        : subscription.vendorName.trim();

      // 1. Insert official expense
      const [exp] = await tx
        .insert(expenses)
        .values({
          divisionId: subscription.divisionId,
          clientId: subscription.clientId ?? null,
          date,
          category: subscription.category,
          description: expenseDescription,
          amount: amountStr,
        })
        .returning({ id: expenses.id });

      if (!exp) throw new Error('Failed to record expense.');

      // 2. Auto-post journal entry atomically inside the same transaction
      const journalRes = await postExpenseJournalEntry({
        expenseId: exp.id,
        amount: amountNum,
        date,
        category: subscription.category,
        description: `Subscription: ${expenseDescription}`,
        divisionId: subscription.divisionId,
        tx,
      });
      if (journalRes.error) {
        throw new Error(journalRes.error);
      }

      // 3. Advance next due date according to frequency
      const nextDate = advanceNextRunDate(
        subscription.nextDueDate,
        subscription.billingCycleDay,
        (subscription.frequency as RecurringFrequency) || 'monthly',
      );
      await tx
        .update(recurringExpenses)
        .set({
          lastPaidDate: date,
          nextDueDate: nextDate,
          updatedAt: new Date(),
        })
        .where(eq(recurringExpenses.id, id));

      return exp.id;
    });

    revalidatePath('/finance/expenses');
    revalidatePath('/finance/recurring');
    revalidatePath('/finance/overview');
    revalidatePath('/accounting/journals');

    return { expenseId: createdExpenseId };
  } catch (err) {
    console.error('Failed to mark subscription as paid:', err);
    return {
      error: err instanceof Error ? err.message : 'Failed to record subscription payment.',
    };
  }
}
