/* eslint-disable @typescript-eslint/no-explicit-any */
'use server';

import { revalidatePath } from 'next/cache';
import {
  getDb,
  invoices,
  quotations,
  billingLineItems,
  income,
  clients,
  divisionBillingSettings,
  eq,
  and,
  inArray,
  paymentAllocations,
  creditApplications,
  sql,
  getInvoiceById,
  addDays,
} from '@pmg/db';
import { getNextDocumentNumber } from '@pmg/db';
import { getSessionOrRedirect } from '@/lib/auth';
import { hasSessionRole } from '@/lib/roles';
import {
  postInvoiceIssueJournalEntry,
  voidInvoiceJournalEntries,
  postPaymentJournalEntries,
  updateInvoiceJournalEntry,
  postInvoiceWriteOffJournalEntry,
  voidInvoiceWriteOffJournalEntries,
} from '@/lib/accounting/posting';
import { isPeriodClosed, getMinAllowedDate, getMinDateErrorMessage } from '@/lib/date-rules';
import { getSASTParts, getSASTToday, getEndOfMonth } from '@/lib/format';
import { CreateInvoiceSchema, type CreateInvoiceInput } from './schemas';
import { hasBillingLineItemItemIdColumn } from './line-item-compat';

class ActionError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ActionError';
  }
}

// ── Shared totals helper ──────────────────────────────────────────────────────

function calcTotals(
  lineItems: {
    quantity: number;
    unitPrice: number;
    vatRate: number;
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
    // Round each line to integer cents the same way `lineTotal` is stored,
    // preventing IEEE-754 drift and keeping subtotal + VAT == total.
    subtotalCents += Math.round((rawTotal - itemDiscountAmount) * 100);
  }

  const discountVal = discountValue ?? 0;
  const discountCents =
    discountType === 'percent'
      ? Math.round(subtotalCents * (discountVal / 100))
      : discountType === 'amount'
        ? Math.min(Math.round(discountVal * 100), subtotalCents)
        : 0;

  const vatBaseCents = subtotalCents - discountCents;
  const vatCents = vatEnabled ? Math.round(vatBaseCents * 0.15) : 0;
  const totalCents = vatBaseCents + vatCents;

  return {
    subtotal: subtotalCents / 100,
    discountAmount: discountCents / 100,
    vatAmount: vatCents / 100,
    total: totalCents / 100,
  };
}

// ── createInvoice ─────────────────────────────────────────────────────────────

export async function createInvoice(
  data: CreateInvoiceInput,
): Promise<{ error?: string; id?: string }> {
  const session = await getSessionOrRedirect();
  if (!hasSessionRole(session, 'admin')) {
    return { error: 'Unauthorized: Admin role required.' };
  }

  try {
    const parsed = CreateInvoiceSchema.safeParse(data);
    if (!parsed.success) {
      return { error: parsed.error.issues[0]?.message ?? 'Validation error' };
    }
    const {
      divisionId,
      clientId,
      invoiceDate,
      dueDate,
      reference,
      notes,
      terms,
      lineItems,
      vatEnabled,
      discountType,
      discountValue,
    } = parsed.data;

    // clientId is required - enforced by Zod but double-check
    if (!clientId) {
      return { error: 'A client is required.' };
    }

    if (vatEnabled) {
      try {
        const { getOrganisationSettings } = await import('@pmg/db');
        if (typeof getOrganisationSettings === 'function') {
          const orgSettings = await getOrganisationSettings();
          if (orgSettings && !orgSettings.vatNumber?.trim()) {
            return {
              error:
                'VAT cannot be enabled: No registered VAT number is configured in Organisation Settings.',
            };
          }
        }
      } catch {
        // Table or settings not initialized
      }
    }

    const { subtotal, discountAmount, vatAmount, total } = calcTotals(
      lineItems,
      vatEnabled,
      discountType,
      discountValue,
    );
    const year = Number(invoiceDate.slice(0, 4)) || getSASTParts().year;
    const documentNumber = await getNextDocumentNumber(divisionId, 'invoice', year);

    const db = getDb();

    const [inserted] = await db
      .insert(invoices)
      .values({
        divisionId,
        clientId,
        documentNumber,
        status: 'draft',
        invoiceDate,
        dueDate: dueDate ?? getEndOfMonth(invoiceDate),
        reference: reference ?? null,
        subtotal: String(subtotal.toFixed(2)),
        discountType: discountType ?? null,
        discountValue: discountValue != null ? String(discountValue) : null,
        discountAmount: String(discountAmount.toFixed(2)),
        vatEnabled: vatEnabled ?? false,
        vatAmount: String(vatAmount.toFixed(2)),
        total: String(total.toFixed(2)),
        notes: notes ?? null,
        terms: terms ?? null,
        createdBy: session.user.id,
      })
      .returning({ id: invoices.id });

    if (!inserted) return { error: 'Failed to create invoice.' };

    await db.insert(billingLineItems).values(
      lineItems.map(
        (
          item: {
            itemId?: string | null;
            description: string;
            quantity: number;
            unitPrice: number;
            vatRate: number;
            discountType?: 'percent' | 'amount' | null;
            discountValue?: number | null;
          },
          i: number,
        ) => {
          const rawTotal = item.quantity * item.unitPrice;
          const itemDiscountVal = item.discountValue ?? 0;
          const itemDiscountAmount =
            item.discountType === 'percent'
              ? rawTotal * (itemDiscountVal / 100)
              : item.discountType === 'amount'
                ? Math.min(itemDiscountVal, rawTotal)
                : 0;

          return {
            documentType: 'invoice' as const,
            documentId: inserted.id,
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
        },
      ),
    );

    revalidatePath('/billing/invoices');
    revalidatePath('/dashboard');

    return { id: inserted.id };
  } catch {
    return { error: 'Failed to save. Please try again.' };
  }
}

// ── updateInvoice ─────────────────────────────────────────────────────────────

// Custom error class to preserve validation messages through transaction boundaries
class InvoiceValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'InvoiceValidationError';
  }
}

export async function updateInvoice(
  id: string,
  data: CreateInvoiceInput,
): Promise<{ error?: string }> {
  const session = await getSessionOrRedirect();
  if (!hasSessionRole(session, 'admin')) {
    return { error: 'Unauthorized: Admin role required.' };
  }

  try {
    const parsed = CreateInvoiceSchema.safeParse(data);
    if (!parsed.success) {
      return { error: parsed.error.issues[0]?.message ?? 'Validation error' };
    }
    const {
      clientId,
      invoiceDate,
      dueDate,
      reference,
      notes,
      terms,
      lineItems,
      vatEnabled,
      discountType,
      discountValue,
    } = parsed.data;

    if (!clientId) {
      return { error: 'A client is required.' };
    }

    if (vatEnabled) {
      try {
        const { getOrganisationSettings } = await import('@pmg/db');
        if (typeof getOrganisationSettings === 'function') {
          const orgSettings = await getOrganisationSettings();
          if (orgSettings && !orgSettings.vatNumber?.trim()) {
            return {
              error:
                'VAT cannot be enabled: No registered VAT number is configured in Organisation Settings.',
            };
          }
        }
      } catch {
        // Table or settings not initialized
      }
    }

    const { subtotal, discountAmount, vatAmount, total } = calcTotals(
      lineItems,
      vatEnabled,
      discountType,
      discountValue,
    );

    const db = getDb();

    // Delete existing line items, update invoice, and reinsert atomically
    const existingRow = await db.transaction(async (tx: any) => {
      const [existingLocked] = await tx
        .select({
          id: invoices.id,
          status: invoices.status,
          invoiceDate: invoices.invoiceDate,
          total: invoices.total,
          documentNumber: invoices.documentNumber,
          divisionId: invoices.divisionId,
        })
        .from(invoices)
        .where(eq(invoices.id, id))
        .for('update');

      if (!existingLocked) throw new InvoiceValidationError('Invoice not found.');

      // Paid, voided, and written-off invoices cannot be edited
      if (existingLocked.status === 'paid') {
        throw new InvoiceValidationError('Paid invoices cannot be edited.');
      }
      if (existingLocked.status === 'void') {
        throw new InvoiceValidationError('Voided invoices cannot be edited.');
      }
      if (existingLocked.status === 'written_off') {
        throw new InvoiceValidationError('Written-off invoices cannot be edited.');
      }

      // We allow editing of draft, issued, or overdue invoices in closed periods
      const isInvoiceEditable =
        existingLocked.status === 'draft' ||
        existingLocked.status === 'issued' ||
        existingLocked.status === 'overdue';
      if (!isInvoiceEditable) {
        if (await isPeriodClosed(existingLocked.invoiceDate)) {
          throw new InvoiceValidationError('Cannot edit an invoice in a closed financial period.');
        }
        if (await isPeriodClosed(invoiceDate)) {
          const minDate = await getMinAllowedDate();
          throw new InvoiceValidationError(getMinDateErrorMessage(minDate));
        }
      }

      await tx
        .delete(billingLineItems)
        .where(
          and(eq(billingLineItems.documentType, 'invoice'), eq(billingLineItems.documentId, id)),
        );

      await tx
        .update(invoices)
        .set({
          clientId,
          invoiceDate,
          dueDate: dueDate ?? null,
          reference: reference ?? null,
          subtotal: String(subtotal.toFixed(2)),
          discountType: discountType ?? null,
          discountValue: discountValue != null ? String(discountValue) : null,
          discountAmount: String(discountAmount.toFixed(2)),
          vatEnabled: vatEnabled ?? false,
          vatAmount: String(vatAmount.toFixed(2)),
          total: String(total.toFixed(2)),
          notes: notes ?? null,
          terms: terms ?? null,
          updatedAt: new Date(),
        })
        .where(eq(invoices.id, id));

      await tx.insert(billingLineItems).values(
        lineItems.map(
          (
            item: {
              itemId?: string | null;
              description: string;
              quantity: number;
              unitPrice: number;
              vatRate: number;
              discountType?: 'percent' | 'amount' | null;
              discountValue?: number | null;
            },
            i: number,
          ) => {
            const rawTotal = item.quantity * item.unitPrice;
            const itemDiscountVal = item.discountValue ?? 0;
            const itemDiscountAmount =
              item.discountType === 'percent'
                ? rawTotal * (itemDiscountVal / 100)
                : item.discountType === 'amount'
                  ? Math.min(itemDiscountVal, rawTotal)
                  : 0;

            return {
              documentType: 'invoice' as const,
              documentId: id,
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
          },
        ),
      );

      return existingLocked;
    });

    if (!existingRow) return { error: 'Invoice not found.' };

    // If an issued/overdue/partially_paid invoice's total or date changed, void the old AR entry and repost
    const totalChanged = existingRow.total !== String(total.toFixed(2));
    const dateChanged = existingRow.invoiceDate !== invoiceDate;
    if (
      (existingRow.status === 'issued' ||
        existingRow.status === 'overdue' ||
        existingRow.status === 'partially_paid') &&
      (totalChanged || dateChanged)
    ) {
      const journalResult = await updateInvoiceJournalEntry({
        invoiceId: id,
        newAmount: total,
        subtotal: Math.max(0, Number((subtotal - discountAmount).toFixed(2))),
        vatAmount,
        vatEnabled: Boolean(vatEnabled),
        date: invoiceDate,
        description: `Invoice ${existingRow.documentNumber}`,
        divisionId: existingRow.divisionId,
      });
      if (journalResult.error) {
        console.warn('Invoice AR update warning:', journalResult.error);
      }
    }

    revalidatePath('/billing/invoices');
    revalidatePath(`/billing/invoices/${id}`);
    revalidatePath('/accounting/journals');
    revalidatePath('/accounting/trial-balance');
    revalidatePath('/accounting/general-ledger');
    revalidatePath('/accounting/profit-and-loss');

    return {};
  } catch (err) {
    // Preserve specific validation error messages
    if (err instanceof InvoiceValidationError) {
      return { error: err.message };
    }
    return { error: 'Failed to save. Please try again.' };
  }
}

// ── convertQuoteToInvoice ─────────────────────────────────────────────────────

export async function convertQuoteToInvoice(
  quotationId: string,
): Promise<{ error?: string; id?: string }> {
  const session = await getSessionOrRedirect();
  if (!hasSessionRole(session, 'admin')) {
    return { error: 'Unauthorized: Admin role required.' };
  }

  try {
    const db = getDb();

    // Load quote - can be accepted or expired (matching Sage accounting workflow)
    const [quote] = await db.select().from(quotations).where(eq(quotations.id, quotationId));

    if (!quote) return { error: 'Quotation not found.' };
    if (quote.status !== 'accepted' && quote.status !== 'expired') {
      return { error: 'Only accepted or expired quotations can be converted to invoices.' };
    }

    const { year } = getSASTParts();
    const today = getSASTToday();
    if (await isPeriodClosed(today)) {
      const minDate = await getMinAllowedDate();
      throw new ActionError(getMinDateErrorMessage(minDate));
    }

    const includeLineItemItemId = await hasBillingLineItemItemIdColumn();

    // Default invoice due date to the last day of the current month
    const calculatedDueDate = getEndOfMonth(today);

    const documentNumber = await getNextDocumentNumber(quote.divisionId, 'invoice', year);

    // Create invoice, copy line items, and mark quote as converted atomically
    const inserted = await db.transaction(async (tx) => {
      // 1. Lock the quotation row to serialize concurrent conversions
      const [quoteLocked] = await tx
        .select()
        .from(quotations)
        .where(eq(quotations.id, quotationId))
        .for('update');

      if (!quoteLocked) throw new InvoiceValidationError('Quotation not found.');
      if (quoteLocked.status !== 'accepted' && quoteLocked.status !== 'expired') {
        throw new InvoiceValidationError(
          'Only accepted or expired quotations can be converted to invoices.',
        );
      }

      // Load quote line items inside the transaction to share the lock
      const quoteLineItems = await tx
        .select({
          sortOrder: billingLineItems.sortOrder,
          ...(includeLineItemItemId ? { itemId: billingLineItems.itemId } : {}),
          description: billingLineItems.description,
          quantity: billingLineItems.quantity,
          unitPrice: billingLineItems.unitPrice,
          discountType: billingLineItems.discountType,
          discountValue: billingLineItems.discountValue,
          discountAmount: billingLineItems.discountAmount,
          vatRate: billingLineItems.vatRate,
          lineTotal: billingLineItems.lineTotal,
        })
        .from(billingLineItems)
        .where(
          and(
            eq(billingLineItems.documentType, 'quote'),
            eq(billingLineItems.documentId, quotationId),
          ),
        );

      // 2. Check if an invoice has already been created for this quotation
      const [existingInvoice] = await tx
        .select({ id: invoices.id })
        .from(invoices)
        .where(eq(invoices.quotationId, quotationId));

      if (existingInvoice) {
        throw new InvoiceValidationError('An invoice has already been created for this quotation.');
      }

      const [inv] = await tx
        .insert(invoices)
        .values({
          divisionId: quoteLocked.divisionId,
          clientId: quoteLocked.clientId,
          documentNumber,
          status: 'draft',
          invoiceDate: today,
          dueDate: calculatedDueDate,
          reference: quoteLocked.reference,
          quotationId: quoteLocked.id,
          subtotal: quoteLocked.subtotal,
          discountType: quoteLocked.discountType,
          discountValue: quoteLocked.discountValue,
          discountAmount: quoteLocked.discountAmount,
          vatEnabled: quoteLocked.vatEnabled,
          vatAmount: quoteLocked.vatAmount,
          total: quoteLocked.total,
          notes: quoteLocked.notes,
          terms: quoteLocked.terms,
          createdBy: session.user.id,
        })
        .returning({ id: invoices.id });

      if (!inv) throw new InvoiceValidationError('Failed to create invoice.');

      // Copy line items
      if (quoteLineItems.length > 0) {
        await tx.insert(billingLineItems).values(
          quoteLineItems.map((li) => ({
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
      }

      // Mark quote as converted
      await tx
        .update(quotations)
        .set({ status: 'converted', updatedAt: new Date() })
        .where(eq(quotations.id, quotationId));

      return inv;
    });

    if (!inserted) return { error: 'Failed to create invoice.' };

    revalidatePath('/billing/invoices');
    revalidatePath('/billing/quotes');
    revalidatePath(`/billing/quotes/${quotationId}`);

    return { id: inserted.id };
  } catch (err) {
    // Preserve specific validation error messages
    if (err instanceof InvoiceValidationError) {
      return { error: err.message };
    }
    return { error: 'Failed to convert. Please try again.' };
  }
}

// ── issueInvoice ──────────────────────────────────────────────────────────────

/**
 * Core issue logic: issues a draft invoice and posts the journal entry atomically.
 * Includes auth check so it is safe as a public server action export.
 * Used by issueInvoice (UI action) and sendDocumentEmailAction.
 */
export async function issueInvoiceInternal(id: string): Promise<{ error?: string }> {
  const session = await getSessionOrRedirect();
  if (!hasSessionRole(session, 'admin')) {
    return { error: 'Unauthorized: Admin role required.' };
  }
  const db = getDb();

  return await db
    .transaction(async (tx) => {
      // Lock the invoice row to prevent concurrent status updates
      const [invoiceLocked] = await tx
        .select({
          id: invoices.id,
          status: invoices.status,
          total: invoices.total,
          subtotal: invoices.subtotal,
          discountAmount: invoices.discountAmount,
          vatAmount: invoices.vatAmount,
          vatEnabled: invoices.vatEnabled,
          invoiceDate: invoices.invoiceDate,
          documentNumber: invoices.documentNumber,
          divisionId: invoices.divisionId,
        })
        .from(invoices)
        .where(eq(invoices.id, id))
        .for('update');

      if (!invoiceLocked) {
        return { error: 'Invoice not found.' };
      }

      if (invoiceLocked.status !== 'draft') {
        return { error: 'Invoice not found or is no longer a draft.' };
      }

      // Atomic status transition within the transaction
      await tx
        .update(invoices)
        .set({ status: 'issued', updatedAt: new Date() })
        .where(eq(invoices.id, id));

      // Auto-post: Dr AR (1100) / Cr Revenue (4010) + Cr VAT Output (2150) if enabled
      // — within the same transaction so if the journal entry fails, the status update is rolled back
      const netSubtotal = Math.max(
        0,
        Number(
          (
            parseFloat(invoiceLocked.subtotal) - parseFloat(invoiceLocked.discountAmount || '0')
          ).toFixed(2),
        ),
      );
      const journalResult = await postInvoiceIssueJournalEntry({
        invoiceId: id,
        amount: parseFloat(invoiceLocked.total),
        subtotal: netSubtotal,
        vatAmount: parseFloat(invoiceLocked.vatAmount || '0'),
        vatEnabled: Boolean(invoiceLocked.vatEnabled),
        date: invoiceLocked.invoiceDate,
        description: `Invoice ${invoiceLocked.documentNumber}`,
        divisionId: invoiceLocked.divisionId,
        tx,
      });

      if (journalResult.error) {
        // Throw to roll back the entire transaction (status stays 'draft')
        throw new Error(`Journal entry failed: ${journalResult.error}`);
      }

      return {};
    })
    .catch((err) => {
      // Transaction rolled back — return error without changing status
      if (err.message?.startsWith('Journal entry failed:')) {
        return { error: err.message };
      }
      return { error: 'Failed to issue invoice. Please try again.' };
    });
}

/**
 * Public action: issues a draft invoice, posts the journal entry,
 * and revalidates cached paths. Used by UI buttons.
 */
export async function issueInvoice(id: string): Promise<{ error?: string }> {
  const session = await getSessionOrRedirect();
  if (!hasSessionRole(session, 'admin')) {
    return { error: 'Unauthorized: Admin role required.' };
  }

  try {
    const result = await issueInvoiceInternal(id);
    if (result.error) return result;

    revalidatePath('/billing/invoices');
    revalidatePath(`/billing/invoices/${id}`);
    revalidatePath('/accounting/journals');
    revalidatePath('/accounting/trial-balance');
    revalidatePath('/accounting/general-ledger');

    return {};
  } catch {
    return { error: 'Failed to issue invoice. Please try again.' };
  }
}

// ── markInvoicePaid ───────────────────────────────────────────────────────────

export async function markInvoicePaid(id: string): Promise<{ error?: string }> {
  const session = await getSessionOrRedirect();
  if (!hasSessionRole(session, 'admin')) {
    return { error: 'Unauthorized: Admin role required.' };
  }

  try {
    const db = getDb();
    const [invoice] = await db.select().from(invoices).where(eq(invoices.id, id));

    if (!invoice) return { error: 'Invoice not found.' };
    if (invoice.status === 'paid') return { error: 'Invoice is already paid.' };
    if (invoice.status === 'void') return { error: 'Cannot mark a voided invoice as paid.' };
    if (invoice.status === 'draft') {
      return { error: 'Issue the invoice before marking it as paid.' };
    }
    if (!invoice.clientId) {
      return { error: 'A client must be set before marking as paid.' };
    }

    // Period lock is checked against TODAY (the payment date), not the invoice
    // date. An invoice can be issued in a prior period and paid late - what
    // matters for the ledger is when the cash was received.
    const paymentDate = getSASTToday();
    if (await isPeriodClosed(paymentDate)) {
      const minDate = await getMinAllowedDate();
      return { error: getMinDateErrorMessage(minDate) };
    }

    // Load client for description
    const [client] = await db
      .select({ name: clients.name, businessName: clients.businessName })
      .from(clients)
      .where(eq(clients.id, invoice.clientId));

    if (!client) return { error: 'Client not found.' };

    const clientLabel = client.businessName ?? client.name;
    const description = `${invoice.documentNumber} - ${clientLabel}`;

    // Post to income ledger and mark invoice paid atomically in a transaction
    const result = await db
      .transaction(async (tx) => {
        // Lock the invoice row to prevent concurrent status updates
        const [invoiceLocked] = await tx
          .select()
          .from(invoices)
          .where(eq(invoices.id, id))
          .for('update');

        if (!invoiceLocked) throw new InvoiceValidationError('Invoice not found.');
        if (invoiceLocked.status === 'paid')
          throw new InvoiceValidationError('Invoice is already paid.');
        if (invoiceLocked.status === 'void')
          throw new InvoiceValidationError('Cannot mark a voided invoice as paid.');
        if (invoiceLocked.status === 'draft')
          throw new InvoiceValidationError('Issue the invoice before marking it as paid.');
        if (!invoiceLocked.clientId)
          throw new InvoiceValidationError('A client must be set before marking as paid.');

        const [[paidAgg], [creditAgg]] = await Promise.all([
          tx
            .select({ sum: sql<string>`coalesce(sum(${paymentAllocations.amount}), 0)` })
            .from(paymentAllocations)
            .where(eq(paymentAllocations.invoiceId, id)),
          tx
            .select({ sum: sql<string>`coalesce(sum(${creditApplications.amount}), 0)` })
            .from(creditApplications)
            .where(eq(creditApplications.invoiceId, id)),
        ]);

        const invoiceTotal = parseFloat(invoiceLocked.total);
        const alreadyPaid = parseFloat(paidAgg?.sum ?? '0');
        const alreadyCredited = parseFloat(creditAgg?.sum ?? '0');
        const writtenOff = parseFloat(invoiceLocked.writeOffAmount || '0');
        const remainingBalance = Math.max(
          0,
          Number((invoiceTotal - alreadyPaid - alreadyCredited - writtenOff).toFixed(2)),
        );

        if (remainingBalance <= 0) {
          throw new InvoiceValidationError('Invoice has no remaining balance to pay.');
        }

        const remainingStr = remainingBalance.toFixed(2);

        const [row] = await tx
          .insert(income)
          .values({
            date: paymentDate,
            divisionId: invoiceLocked.divisionId!,
            clientId: invoiceLocked.clientId!,
            description,
            amount: remainingStr,
          })
          .returning({ id: income.id });

        if (!row) throw new InvoiceValidationError('Failed to post income record.');

        // Link the income to this invoice via payment_allocations so credit-balance
        // calculations (sum(income) - sum(payment_allocations)) don't treat this
        // payment as unallocated/free credit.
        await tx.insert(paymentAllocations).values({
          incomeId: row.id,
          invoiceId: id,
          amount: remainingStr,
        });

        await tx
          .update(invoices)
          .set({
            status: 'paid',
            paidAt: new Date(),
            incomeId: row.id,
            updatedAt: new Date(),
          })
          .where(eq(invoices.id, id));

        // Auto-post: Dr Bank (1010) / Cr AR (1100) + Dr Savings / Cr Bank (PMG share)
        // — within the same transaction so a journal-posting failure (e.g. closed
        // period) rolls back the whole payment instead of leaving it unbacked.
        const journalResult = await postPaymentJournalEntries({
          incomeId: row.id,
          amount: remainingBalance,
          date: paymentDate,
          description,
          divisionId: invoiceLocked.divisionId,
          tx,
        });

        if (journalResult.error) {
          throw new Error(`Journal entry failed: ${journalResult.error}`);
        }

        return { incomeRow: row, invoiceLocked };
      })
      .catch((err) => {
        if (err instanceof InvoiceValidationError) throw err;
        if (err.message?.startsWith('Journal entry failed:')) {
          throw new InvoiceValidationError(err.message);
        }
        throw err;
      });

    if (!result) return { error: 'Failed to post income record.' };

    revalidatePath('/billing/invoices');
    revalidatePath(`/billing/invoices/${id}`);
    revalidatePath('/billing/payments');
    revalidatePath('/dashboard');
    revalidatePath('/accounting/journals');
    revalidatePath('/accounting/trial-balance');
    revalidatePath('/accounting/general-ledger');
    revalidatePath('/accounting/profit-and-loss');

    return {};
  } catch (err) {
    // Preserve specific validation error messages
    if (err instanceof InvoiceValidationError) {
      return { error: err.message };
    }
    return { error: 'Failed to mark as paid. Please try again.' };
  }
}

// ── voidInvoice ───────────────────────────────────────────────────────────────

const VOIDABLE_INVOICE_STATUSES = ['draft', 'issued', 'overdue'] as const;

/**
 * Core void logic without auth or path revalidation. Used by voidInvoice (UI
 * action) and bulkVoidInvoices, so each invoice in a bulk operation gets its
 * own independent transaction — one invoice failing (e.g. a closed period)
 * doesn't block the rest of the batch.
 */
async function voidInvoiceInternal(id: string): Promise<{ error?: string }> {
  const db = getDb();

  // Reverse any credit applications. This is a defensive no-op in practice:
  // any positive credit allocation already flips an invoice's status to
  // partially_paid/paid, so a draft/issued/overdue invoice reaching this
  // point should never actually have one — but it's cheap insurance.
  const { reverseCreditApplication } = await import('@/app/actions/credit-management');
  const reverseRes = await reverseCreditApplication(id);
  if (reverseRes.error) return { error: reverseRes.error };

  return await db
    .transaction(async (tx) => {
      // Lock the invoice row to prevent concurrent status updates
      const [invoiceLocked] = await tx
        .select({ id: invoices.id, status: invoices.status })
        .from(invoices)
        .where(eq(invoices.id, id))
        .for('update');

      if (!invoiceLocked) return { error: 'Invoice not found.' };
      if (!VOIDABLE_INVOICE_STATUSES.includes(invoiceLocked.status as any)) {
        return {
          error:
            invoiceLocked.status === 'paid' || invoiceLocked.status === 'void'
              ? `Invoice is already ${invoiceLocked.status}.`
              : 'Only draft, issued, or overdue invoices can be voided. Reverse any payments on this invoice first.',
        };
      }

      await tx
        .update(invoices)
        .set({ status: 'void', updatedAt: new Date() })
        .where(eq(invoices.id, id));

      // Void the AR journal entry within the same transaction so a failure
      // rolls back the status change instead of leaving it unbacked.
      const journalResult = await voidInvoiceJournalEntries(id, tx);
      if (journalResult.error) {
        throw new Error(`Journal void failed: ${journalResult.error}`);
      }

      return {};
    })
    .catch((err) => {
      if (err.message?.startsWith('Journal void failed:')) {
        return { error: err.message };
      }
      return { error: 'Failed to void invoice. Please try again.' };
    });
}

export async function voidInvoice(id: string): Promise<{ error?: string }> {
  const session = await getSessionOrRedirect();
  if (!hasSessionRole(session, 'admin')) {
    return { error: 'Unauthorized: Admin role required.' };
  }

  try {
    const result = await voidInvoiceInternal(id);
    if (result.error) return result;

    revalidatePath('/billing/invoices');
    revalidatePath(`/billing/invoices/${id}`);
    revalidatePath('/accounting/journals');
    revalidatePath('/accounting/trial-balance');
    revalidatePath('/accounting/general-ledger');

    return {};
  } catch {
    return { error: 'Failed to void invoice. Please try again.' };
  }
}

// ── bulkIssueInvoices ─────────────────────────────────────────────────────────

export async function bulkIssueInvoices(
  ids: string[],
): Promise<{ error?: string; successCount?: number; failedIds?: string[] }> {
  const session = await getSessionOrRedirect();
  if (!hasSessionRole(session, 'admin')) {
    return { error: 'Unauthorized: Admin role required.' };
  }

  try {
    if (ids.length === 0) return { successCount: 0 };

    const db = getDb();

    // Find eligible draft invoices in the selected set
    const eligible = await db
      .select({ id: invoices.id })
      .from(invoices)
      .where(and(inArray(invoices.id, ids), eq(invoices.status, 'draft')));

    const eligibleIds = eligible.map((inv) => inv.id);
    if (eligibleIds.length === 0) {
      return { error: 'No draft invoices selected.' };
    }

    // Issue each invoice via the shared helper (own transaction, status +
    // journal entry) so one failure doesn't block the rest of the batch.
    let successCount = 0;
    const failedIds: string[] = [];
    for (const id of eligibleIds) {
      const result = await issueInvoiceInternal(id);
      if (result.error) {
        failedIds.push(id);
      } else {
        successCount++;
      }
    }

    if (successCount === 0) {
      return { error: 'No invoices were updated.', failedIds };
    }

    revalidatePath('/billing/invoices');
    revalidatePath('/accounting/journals');
    revalidatePath('/accounting/trial-balance');
    return { successCount, failedIds: failedIds.length > 0 ? failedIds : undefined };
  } catch {
    return { error: 'Failed to bulk issue invoices.' };
  }
}

// ── bulkVoidInvoices ──────────────────────────────────────────────────────────

export async function bulkVoidInvoices(
  ids: string[],
): Promise<{ error?: string; successCount?: number; failedIds?: string[] }> {
  const session = await getSessionOrRedirect();
  if (!hasSessionRole(session, 'admin')) {
    return { error: 'Unauthorized: Admin role required.' };
  }

  try {
    if (ids.length === 0) return { successCount: 0 };

    const db = getDb();

    // Find eligible invoices to void (draft, issued, overdue - NOT paid or void)
    const eligible = await db
      .select({ id: invoices.id })
      .from(invoices)
      .where(
        and(inArray(invoices.id, ids), inArray(invoices.status, [...VOIDABLE_INVOICE_STATUSES])),
      );

    const eligibleIds = eligible.map((inv) => inv.id);
    if (eligibleIds.length === 0) {
      return { error: 'No voidable invoices selected.' };
    }

    // Void each invoice via the shared helper (own transaction, credit
    // reversal + status + journal void) so one failure doesn't block the rest.
    let successCount = 0;
    const failedIds: string[] = [];
    for (const id of eligibleIds) {
      const result = await voidInvoiceInternal(id);
      if (result.error) {
        failedIds.push(id);
      } else {
        successCount++;
      }
    }

    if (successCount === 0) {
      return { error: 'No invoices were voided.', failedIds };
    }

    revalidatePath('/billing/invoices');
    revalidatePath('/accounting/journals');
    revalidatePath('/accounting/trial-balance');
    return { successCount, failedIds: failedIds.length > 0 ? failedIds : undefined };
  } catch {
    return { error: 'Failed to bulk void invoices.' };
  }
}

// ── writeOffInvoice ──────────────────────────────────────────────────────────

export async function writeOffInvoice(id: string, reason: string): Promise<{ error?: string }> {
  const session = await getSessionOrRedirect();
  if (!hasSessionRole(session, 'admin')) {
    return { error: 'Unauthorized: Admin role required.' };
  }

  try {
    const db = getDb();
    const writeOffDate = getSASTToday();

    if (await isPeriodClosed(writeOffDate)) {
      const minDate = await getMinAllowedDate();
      return { error: getMinDateErrorMessage(minDate) };
    }

    await db.transaction(async (tx) => {
      const [invoice] = await tx
        .select({
          id: invoices.id,
          status: invoices.status,
          total: invoices.total,
          documentNumber: invoices.documentNumber,
          divisionId: invoices.divisionId,
        })
        .from(invoices)
        .where(eq(invoices.id, id))
        .for('update');
      if (!invoice) throw new Error('Invoice not found.');
      if (!['issued', 'overdue', 'partially_paid'].includes(invoice.status)) {
        throw new Error('Only issued, overdue, or partially paid invoices can be written off.');
      }

      // Calculate total allocations (cash + credit notes) within transaction under lock
      const [[sumAgg], [creditAgg]] = await Promise.all([
        tx
          .select({ sum: sql<string>`coalesce(sum(${paymentAllocations.amount}), 0)` })
          .from(paymentAllocations)
          .where(eq(paymentAllocations.invoiceId, id)),
        tx
          .select({ sum: sql<string>`coalesce(sum(${creditApplications.amount}), 0)` })
          .from(creditApplications)
          .where(eq(creditApplications.invoiceId, id)),
      ]);

      const totalAllocated = parseFloat(sumAgg?.sum ?? '0') + parseFloat(creditAgg?.sum ?? '0');

      const total = parseFloat(invoice.total);
      const outstanding = Math.max(0, Number((total - totalAllocated).toFixed(2)));

      if (outstanding <= 0) {
        throw new Error('Invoice has no outstanding balance to write off.');
      }

      const updateResult = await tx
        .update(invoices)
        .set({
          status: 'written_off',
          writeOffAmount: String(outstanding),
          updatedAt: new Date(),
        })
        .where(and(eq(invoices.id, id), eq(invoices.status, invoice.status)))
        .returning({ id: invoices.id });

      if (updateResult.length === 0) {
        throw new Error('Invoice status changed concurrently. Write-off aborted.');
      }

      const journalResult = await postInvoiceWriteOffJournalEntry({
        invoiceId: id,
        amount: outstanding,
        date: writeOffDate,
        description: `Write-off Invoice ${invoice.documentNumber}: ${reason}`,
        sourceDocumentNumber: invoice.documentNumber,
        divisionId: invoice.divisionId,
        tx,
      });

      if (journalResult.error) {
        throw new Error(journalResult.error);
      }
    });

    revalidatePath('/billing/invoices');
    revalidatePath(`/billing/invoices/${id}`);
    revalidatePath('/accounting/journals');
    revalidatePath('/accounting/trial-balance');
    revalidatePath('/accounting/general-ledger');

    return {};
  } catch (err: any) {
    if (err?.message === 'NEXT_REDIRECT') throw err;
    return { error: err.message || 'Failed to write off invoice. Please try again.' };
  }
}

export async function fetchInvoicesByMonth(
  year: number,
  month: number,
  divisionId?: string,
  status?: string,
) {
  await getSessionOrRedirect();
  const { getAllInvoices } = await import('@pmg/db');

  const result = await getAllInvoices(
    { month: `${year}-${month.toString().padStart(2, '0')}`, divisionId, status },
    { page: 1, pageSize: 1000 },
  );

  return result;
}

export async function fetchInvoicesByYear(year: number, divisionId?: string, status?: string) {
  await getSessionOrRedirect();
  const { getAllInvoices } = await import('@pmg/db');
  return getAllInvoices({ year, divisionId, status }, { page: 1, pageSize: 5000 });
}

// ── restoreWriteOffInvoice ──────────────────────────────────────────────────

export async function restoreWriteOffInvoice(id: string): Promise<{ error?: string }> {
  const session = await getSessionOrRedirect();
  if (!hasSessionRole(session, 'admin')) {
    return { error: 'Unauthorized: Admin role required.' };
  }

  try {
    const db = getDb();
    const today = getSASTToday();

    if (await isPeriodClosed(today)) {
      const minDate = await getMinAllowedDate();
      return { error: getMinDateErrorMessage(minDate) };
    }

    await db.transaction(async (tx) => {
      const [invoice] = await tx
        .select({
          id: invoices.id,
          status: invoices.status,
          total: invoices.total,
          dueDate: invoices.dueDate,
          documentNumber: invoices.documentNumber,
          divisionId: invoices.divisionId,
          writeOffAmount: invoices.writeOffAmount,
        })
        .from(invoices)
        .where(eq(invoices.id, id))
        .for('update');

      if (!invoice) throw new Error('Invoice not found.');
      const currentWriteOff = parseFloat(invoice.writeOffAmount ?? '0');
      if (invoice.status !== 'written_off' && currentWriteOff <= 0) {
        throw new Error('Invoice is not written off.');
      }

      const [[sumAgg], [creditAgg]] = await Promise.all([
        tx
          .select({ sum: sql<string>`coalesce(sum(${paymentAllocations.amount}), 0)` })
          .from(paymentAllocations)
          .where(eq(paymentAllocations.invoiceId, id)),
        tx
          .select({ sum: sql<string>`coalesce(sum(${creditApplications.amount}), 0)` })
          .from(creditApplications)
          .where(eq(creditApplications.invoiceId, id)),
      ]);

      const totalAllocated = parseFloat(sumAgg?.sum ?? '0') + parseFloat(creditAgg?.sum ?? '0');
      const invoiceTotal = parseFloat(invoice.total);

      let restoredStatus: 'paid' | 'partially_paid' | 'overdue' | 'issued';
      if (totalAllocated >= invoiceTotal) {
        restoredStatus = 'paid';
      } else if (totalAllocated > 0) {
        restoredStatus = 'partially_paid';
      } else if (invoice.dueDate && invoice.dueDate < today) {
        restoredStatus = 'overdue';
      } else {
        restoredStatus = 'issued';
      }

      await tx
        .update(invoices)
        .set({
          status: restoredStatus,
          writeOffAmount: '0',
          updatedAt: new Date(),
        })
        .where(eq(invoices.id, id));

      const voidResult = await voidInvoiceWriteOffJournalEntries(id, tx);
      if (voidResult.error) {
        throw new Error(voidResult.error);
      }
    });

    revalidatePath('/billing/invoices');
    revalidatePath(`/billing/invoices/${id}`);
    revalidatePath('/accounting/journals');
    revalidatePath('/accounting/trial-balance');
    revalidatePath('/accounting/general-ledger');

    return {};
  } catch (err: any) {
    if (err?.message === 'NEXT_REDIRECT') throw err;
    console.error('Failed to restore write-off invoice:', err);
    return { error: err?.message || 'Failed to remove write-off.' };
  }
}

// ── duplicateInvoice ────────────────────────────────────────────────────────

export async function duplicateInvoice(id: string): Promise<{ error?: string; id?: string }> {
  const session = await getSessionOrRedirect();
  if (!hasSessionRole(session, 'admin')) {
    return { error: 'Unauthorized: Admin role required.' };
  }

  try {
    const source = await getInvoiceById(id);
    if (!source) return { error: 'Invoice not found.' };

    const todayStr = getSASTToday();

    // Preserve the same payment terms offset as original (days between invoiceDate and dueDate)
    let newDueDate: string | null = null;
    if (source.dueDate && source.invoiceDate) {
      const origIssue = new Date(source.invoiceDate);
      const origDue = new Date(source.dueDate);
      const diffDays = Math.round(
        (origDue.getTime() - origIssue.getTime()) / (1000 * 60 * 60 * 24),
      );
      newDueDate = addDays(todayStr, Math.max(0, diffDays));
    } else {
      newDueDate = addDays(todayStr, 30);
    }

    const year = Number(todayStr.slice(0, 4));
    const documentNumber = await getNextDocumentNumber(source.divisionId, 'invoice', year);

    const db = getDb();
    const includeLineItemItemId = await hasBillingLineItemItemIdColumn();

    const { id: insertedId } = await db.transaction(async (tx) => {
      const [inserted] = await tx
        .insert(invoices)
        .values({
          divisionId: source.divisionId,
          clientId: source.clientId,
          documentNumber,
          status: 'draft',
          invoiceDate: todayStr,
          dueDate: newDueDate,
          // Reference is copied from the source invoice
          reference: source.reference ?? null,
          subtotal: source.subtotal,
          discountType: source.discountType ?? null,
          discountValue: source.discountValue ?? null,
          discountAmount: source.discountAmount ?? '0',
          vatEnabled: source.vatEnabled,
          vatAmount: source.vatAmount,
          total: source.total,
          notes: source.notes ?? null,
          terms: source.terms ?? null,
          createdBy: session.user.id,
        })
        .returning({ id: invoices.id });

      if (!inserted) {
        throw new Error('Failed to duplicate invoice.');
      }

      if (source.lineItems && source.lineItems.length > 0) {
        await tx.insert(billingLineItems).values(
          source.lineItems.map((li, i) => ({
            documentType: 'invoice' as const,
            documentId: inserted.id,
            sortOrder: i,
            ...(includeLineItemItemId ? { itemId: li.itemId ?? null } : {}),
            description: li.description,
            quantity: li.quantity,
            unitPrice: li.unitPrice,
            discountType: li.discountType ?? null,
            discountValue: li.discountValue ?? null,
            discountAmount: li.discountAmount ?? '0',
            vatRate: li.vatRate,
            lineTotal: li.lineTotal,
          })),
        );
      }

      return { id: inserted.id };
    });

    revalidatePath('/billing/invoices');
    return { id: insertedId };
  } catch (err: any) {
    if (err?.message === 'NEXT_REDIRECT') throw err;
    console.error('duplicateInvoice error:', err);
    return { error: 'Failed to duplicate invoice. Please try again.' };
  }
}
