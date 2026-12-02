/* eslint-disable @typescript-eslint/no-explicit-any */
'use server';

import { revalidatePath } from 'next/cache';
import {
  getDb,
  invoices,
  income,
  clients,
  paymentAllocations,
  creditApplications,
  creditNotes,
  eq,
  and,
  sql,
  desc,
  asc,
  divisions,
  divisionBillingSettings,
  inArray,
  notInArray,
} from '@pmg/db';
import { getSessionOrRedirect } from '@/lib/auth';
import { hasSessionRole } from '@/lib/roles';

class PaymentValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'PaymentValidationError';
  }
}
import { isPeriodClosed, getMinAllowedDate, getMinDateErrorMessage } from '@/lib/date-rules';
import { getSASTToday, fmtDateLong } from '@/lib/format';
import { deleteIncome } from '@/actions/analytics/income';
import {
  postPaymentJournalEntries,
  updatePaymentJournalEntries,
  postBadDebtRecoveryJournalEntry,
} from '@/lib/accounting/posting';
import { getPortalBaseUrl } from '@/lib/portal-url';
import { formatPaymentDescription } from '@pmg/billing/client-billing-helpers';
import { RecordPaymentSchema, AdjustPaymentSchema } from './schemas';

export interface PaymentAllocationInput {
  invoiceId: string;
  amount: number;
}

export interface PaymentInput {
  clientId: string;
  divisionId: string;
  date: string;
  description: string;
  amount: number;
  allocations: PaymentAllocationInput[];
  sendReceiptEmail?: boolean;
}

/**
 * ── getClientOutstandingInvoices ───────────────────────────────────────────────
 * Fetches all invoices for a client that are unpaid or partially paid,
 * aggregating any existing allocations to calculate remaining outstanding balances.
 * Sorted chronologically (oldest first).
 */
export async function getClientOutstandingInvoices(clientId: string) {
  await getSessionOrRedirect();

  try {
    const db = getDb();

    // Query invoices with status in ('issued', 'partially_paid', 'overdue')
    const rows = await db
      .select({
        id: invoices.id,
        documentNumber: invoices.documentNumber,
        invoiceDate: invoices.invoiceDate,
        dueDate: invoices.dueDate,
        total: invoices.total,
        divisionId: invoices.divisionId,
        allocatedAmount: sql<string>`(
          COALESCE(SUM(${paymentAllocations.amount}), 0)
          +
          COALESCE((SELECT SUM(amount) FROM credit_applications WHERE invoice_id = ${invoices.id}), 0)
        )::text`,
      })
      .from(invoices)
      .leftJoin(paymentAllocations, eq(paymentAllocations.invoiceId, invoices.id))
      .where(
        and(
          eq(invoices.clientId, clientId),
          sql`${invoices.status} IN ('issued', 'partially_paid', 'overdue')`,
        ),
      )
      .groupBy(
        invoices.id,
        invoices.documentNumber,
        invoices.invoiceDate,
        invoices.dueDate,
        invoices.total,
        invoices.divisionId,
      )
      .orderBy(asc(invoices.invoiceDate));

    return rows.map((r) => {
      const total = parseFloat(r.total);
      const allocated = parseFloat(r.allocatedAmount);
      const outstanding = Math.max(0, total - allocated);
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
  } catch (err) {
    console.error('Failed to fetch client outstanding invoices:', err);
    throw new Error('Failed to load outstanding invoices.');
  }
}

/**
 * ── getClientCreditBalance ─────────────────────────────────────────────────────
 * Calculates the dynamic unallocated credit balance (retainer/deposit) for a client:
 * sum(income.amount) - sum(payment_allocations.amount) for all historical transactions.
 */
export async function getClientCreditBalance(clientId: string): Promise<number> {
  await getSessionOrRedirect();

  try {
    const db = getDb();

    // Sum all income rows
    const [incomeAgg] = await db
      .select({ totalPaid: sql<string>`coalesce(sum(${income.amount}), 0)` })
      .from(income)
      .where(eq(income.clientId, clientId));

    // Sum all allocations for invoices belonging to this client
    const [allocationAgg] = await db
      .select({ totalAllocated: sql<string>`coalesce(sum(${paymentAllocations.amount}), 0)` })
      .from(paymentAllocations)
      .innerJoin(invoices, eq(invoices.id, paymentAllocations.invoiceId))
      .where(eq(invoices.clientId, clientId));

    const totalPaid = parseFloat(incomeAgg?.totalPaid ?? '0');
    const totalAllocated = parseFloat(allocationAgg?.totalAllocated ?? '0');

    return Math.max(0, totalPaid - totalAllocated);
  } catch (err) {
    console.error('Failed to calculate client credit balance:', err);
    return 0;
  }
}

/**
 * ── recordClientPayment ────────────────────────────────────────────────────────
 * Transactionally saves a cash payment (income row), maps allocations inside payment_allocations,
 * updates invoice states, and revalidates Next.js page caches.
 */
export async function recordClientPayment(
  data: PaymentInput,
): Promise<{ error?: string; success?: boolean }> {
  const session = await getSessionOrRedirect();
  if (!hasSessionRole(session, 'admin')) {
    return { error: 'Unauthorized: Admin role required.' };
  }

  try {
    const rawAllocations = data.allocations || [];
    const validation = RecordPaymentSchema.safeParse({
      clientId: data.clientId,
      divisionId: data.divisionId,
      date: data.date,
      amount: data.amount,
      method: (data as any).method || 'bank_transfer',
      reference: (data as any).reference || null,
      description: data.description || null,
      sendReceiptEmail: Boolean(data.sendReceiptEmail),
      allocations: rawAllocations,
    });
    if (!validation.success) {
      return { error: validation.error.issues[0]?.message ?? 'Invalid payment data' };
    }

    // Filter to positive allocations only for invoice settlement
    const cleanAllocations = rawAllocations
      .map((a) => ({ invoiceId: a.invoiceId, amount: Number(a.amount) || 0 }))
      .filter((a) => a.amount > 0);

    const db = getDb();

    // 1. Check period lock and future date
    const today = getSASTToday();
    if (data.date > today) {
      return { error: 'Payment date cannot be in the future.' };
    }

    if (await isPeriodClosed(data.date)) {
      const minDate = await getMinAllowedDate();
      return { error: getMinDateErrorMessage(minDate) };
    }

    // 2. Fetch client details
    const [client] = await db
      .select({ name: clients.name, businessName: clients.businessName, email: clients.email })
      .from(clients)
      .where(eq(clients.id, data.clientId));

    if (!client) return { error: 'Client not found.' };
    const clientLabel = client.businessName ?? client.name;

    // Resolve division id (safeguard fallback to first division)
    let finalDivisionId = data.divisionId;
    if (!finalDivisionId) {
      const [firstDiv] = await db.select({ id: divisions.id }).from(divisions).limit(1);
      if (firstDiv) {
        finalDivisionId = firstDiv.id;
      } else {
        return { error: 'No divisions configured in the system.' };
      }
    }

    // 3. Fetch invoice document numbers upfront for auto-reference and email
    const allocatedInvoiceIds = cleanAllocations.map((a) => a.invoiceId);
    const invDocs =
      allocatedInvoiceIds.length > 0
        ? await db
            .select({ id: invoices.id, documentNumber: invoices.documentNumber })
            .from(invoices)
            .where(inArray(invoices.id, allocatedInvoiceIds))
        : [];
    const invDocMap = new Map(invDocs.map((d) => [d.id, d.documentNumber]));

    const allocatedInvoicesInfo: { documentNumber: string; amount: string }[] = [];
    for (const alloc of cleanAllocations) {
      const docNum = invDocMap.get(alloc.invoiceId);
      if (docNum) {
        allocatedInvoicesInfo.push({
          documentNumber: docNum,
          amount: `R ${Number(alloc.amount).toLocaleString('en-ZA', { minimumFractionDigits: 2 })}`,
        });
      }
    }

    // 4. Generate trusted auto-reference from invoice document numbers
    const totalAllocated = cleanAllocations.reduce((sum, a) => sum + a.amount, 0);
    const excessAmount = data.amount - totalAllocated;

    // Server-side guard: the UI already prevents this, but this is a Server
    // Action and can be called directly regardless of the UI, so it must be
    // enforced here too — allocations can never exceed the cash actually
    // received (allocating less is fine; the remainder becomes unallocated
    // credit via excessAmount above).
    if (excessAmount < -0.01) {
      return { error: 'Total allocations exceed the payment amount received.' };
    }

    const autoReference = formatPaymentDescription({
      invoiceNumbers: allocatedInvoicesInfo.map((i) => i.documentNumber),
      amount: data.amount,
      excessAmount,
      clientLabel,
      bankReference: data.description,
    });

    // 5. Execute database operations in a transaction
    const recoveriesToPost: { invoiceId: string; amount: number; documentNumber: string }[] = [];

    const recordedIncomeId = await db.transaction(async (tx) => {
      // A. Create the core payment row with the trusted auto-reference
      const [incomeRow] = await tx
        .insert(income)
        .values({
          date: data.date,
          divisionId: finalDivisionId,
          clientId: data.clientId,
          description: autoReference,
          amount: String(data.amount),
        })
        .returning({ id: income.id });

      if (!incomeRow) throw new Error('Failed to record cash receipt.');

      // B. Insert allocations and transition invoice statuses
      for (const alloc of cleanAllocations) {
        if (alloc.amount <= 0) continue;

        // Lock the invoice row first to serialize concurrent updates
        const [invoiceRow] = await tx
          .select({
            total: invoices.total,
            writeOffAmount: invoices.writeOffAmount,
            documentNumber: invoices.documentNumber,
            clientId: invoices.clientId,
            divisionId: invoices.divisionId,
          })
          .from(invoices)
          .where(eq(invoices.id, alloc.invoiceId))
          .for('update');

        if (!invoiceRow) throw new Error('Invoice not found for allocation.');
        if (invoiceRow.clientId !== data.clientId || invoiceRow.divisionId !== finalDivisionId) {
          throw new Error(
            `Invoice ${invoiceRow.documentNumber} does not match the payment client or division.`,
          );
        }

        // Verify balance before allocation
        const [[sumAggBefore], [creditAggBefore]] = await Promise.all([
          tx
            .select({ sum: sql<string>`coalesce(sum(${paymentAllocations.amount}), 0)` })
            .from(paymentAllocations)
            .where(eq(paymentAllocations.invoiceId, alloc.invoiceId)),
          tx
            .select({ sum: sql<string>`coalesce(sum(${creditApplications.amount}), 0)` })
            .from(creditApplications)
            .where(eq(creditApplications.invoiceId, alloc.invoiceId)),
        ]);

        const totalAllocatedBefore =
          parseFloat(sumAggBefore?.sum ?? '0') + parseFloat(creditAggBefore?.sum ?? '0');
        const invoiceTotalBefore = parseFloat(invoiceRow.total);
        const outstandingBefore = Math.max(0, invoiceTotalBefore - totalAllocatedBefore);

        if (alloc.amount > outstandingBefore + 0.01) {
          throw new Error(
            `Payment allocation of R${alloc.amount.toFixed(2)} exceeds outstanding balance for invoice ${invoiceRow.documentNumber}`,
          );
        }

        // Insert allocation link
        await tx.insert(paymentAllocations).values({
          incomeId: incomeRow.id,
          invoiceId: alloc.invoiceId,
          amount: String(alloc.amount),
        });

        // Sum allocations and credit applications for this invoice
        const [[sumAgg], [creditAgg]] = await Promise.all([
          tx
            .select({ sum: sql<string>`coalesce(sum(${paymentAllocations.amount}), 0)` })
            .from(paymentAllocations)
            .where(eq(paymentAllocations.invoiceId, alloc.invoiceId)),
          tx
            .select({ sum: sql<string>`coalesce(sum(${creditApplications.amount}), 0)` })
            .from(creditApplications)
            .where(eq(creditApplications.invoiceId, alloc.invoiceId)),
        ]);

        if (invoiceRow) {
          const invoiceTotal = parseFloat(invoiceRow.total);
          const totalAllocated = parseFloat(sumAgg?.sum ?? '0') + parseFloat(creditAgg?.sum ?? '0');
          const writeOffAmount = parseFloat(invoiceRow.writeOffAmount || '0');

          if (writeOffAmount > 0) {
            const recoveryAmount = Math.min(alloc.amount, writeOffAmount);
            if (recoveryAmount > 0) {
              recoveriesToPost.push({
                invoiceId: alloc.invoiceId,
                amount: recoveryAmount,
                documentNumber: invoiceRow.documentNumber,
              });
            }
          }

          if (totalAllocated >= invoiceTotal - 0.005) {
            await tx
              .update(invoices)
              .set({
                status: 'paid',
                paidAt: new Date(),
                incomeId: incomeRow.id, // Legacy backwards compatibility
                updatedAt: new Date(),
              })
              .where(eq(invoices.id, alloc.invoiceId));
          } else if (
            writeOffAmount > 0 &&
            totalAllocated + writeOffAmount >= invoiceTotal - 0.005
          ) {
            await tx
              .update(invoices)
              .set({
                status: 'written_off',
                paidAt: null,
                incomeId: null,
                updatedAt: new Date(),
              })
              .where(eq(invoices.id, alloc.invoiceId));
          } else {
            await tx
              .update(invoices)
              .set({
                status: 'partially_paid',
                paidAt: null,
                incomeId: null,
                updatedAt: new Date(),
              })
              .where(eq(invoices.id, alloc.invoiceId));
          }
        }
      }
      // C. Post bad debt recovery journal entries
      for (const rec of recoveriesToPost) {
        const recoveryResult = await postBadDebtRecoveryJournalEntry({
          incomeId: incomeRow.id,
          invoiceId: rec.invoiceId,
          amount: rec.amount,
          date: data.date,
          description: `Bad Debt Recovery - ${rec.documentNumber}`,
          divisionId: finalDivisionId,
          tx,
        });
        if (recoveryResult.error) {
          throw new Error(`Bad debt recovery journal failed: ${recoveryResult.error}`);
        }
      }

      // D. Check for overpayment and create credit note
      if (excessAmount > 0) {
        const { createCreditNote } = await import('./credits');
        const creditNoteRes = await createCreditNote({
          clientId: data.clientId,
          divisionId: finalDivisionId,
          type: 'overpayment',
          amount: excessAmount,
          reason: data.description
            ? `Overpayment from: ${data.description}`
            : 'Client payment overpayment',
          originalPaymentId: incomeRow.id,
          tx,
        });
        if (creditNoteRes.error) {
          throw new Error(`Failed to create credit note for overpayment: ${creditNoteRes.error}`);
        }
      }

      // E. Auto-post double-entry journal entry (Dr 1010 Bank / Cr 1100 AR).
      // PMG Share (25%) auto-transfer to Savings (1020) is deprecated — pass pmgShareAmount: 0.
      const journalResult = await postPaymentJournalEntries({
        incomeId: incomeRow.id,
        amount: data.amount,
        pmgShareAmount: 0,
        date: data.date,
        description: autoReference,
        divisionId: finalDivisionId,
        tx,
      });
      if (journalResult?.error) {
        throw new Error(`Journal auto-post failed: ${journalResult.error}`);
      }

      return { incomeId: incomeRow.id, pmgShareAmount: 0 };
    });

    // 5. Revalidate cache
    revalidatePath('/billing/invoices');
    revalidatePath('/billing/payments');
    revalidatePath('/dashboard');
    revalidatePath('/finance');
    revalidatePath('/finance/overview');
    revalidatePath('/accounting/journals');
    revalidatePath('/accounting/trial-balance');
    revalidatePath('/accounting/general-ledger');
    revalidatePath('/accounting/profit-and-loss');

    // 6. Trigger Payment Thank You email receipt via Resend
    if (data.sendReceiptEmail && client.email) {
      try {
        // Fetch division billing config and division details
        const [billingConfig] = await db
          .select()
          .from(divisionBillingSettings)
          .where(eq(divisionBillingSettings.divisionId, finalDivisionId));

        const [divRow] = await db
          .select({ name: divisions.name })
          .from(divisions)
          .where(eq(divisions.id, finalDivisionId));

        const {
          createEmailClient,
          PaymentThankYouEmail,
          DEFAULT_REPLY_TO,
          resolveDivisionSenderName,
          resolveDefaultFromEmail,
          resolveResendApiKey,
        } = await import('@pmg/emails');

        const apiKey = resolveResendApiKey(divRow?.name);
        if (apiKey) {
          const defaultFrom = resolveDefaultFromEmail(divRow?.name);
          const fromName = resolveDivisionSenderName(divRow?.name);

          // Resolve info subdomain sender (helper matching email-delivery.ts)
          let fromEmail = defaultFrom;
          if (billingConfig?.divisionWebsite) {
            const domain = billingConfig.divisionWebsite
              .trim()
              .replace(/^(https?:\/\/)?(www\.)?/, '')
              .split('/')[0]
              .toLowerCase();
            if (domain) {
              fromEmail = domain.startsWith('info.')
                ? `noreply@${domain}`
                : `noreply@info.${domain}`;
            }
          }

          const emailClient = createEmailClient({
            apiKey,
            from: `${fromName} <${fromEmail}>`,
            adminEmail: fromEmail,
          });

          const portalBaseUrl = getPortalBaseUrl();
          const portalUrl = `${portalBaseUrl}/statements`;

          const emailProps = {
            clientName: client.businessName || client.name,
            amountPaid: `R ${Number(data.amount).toLocaleString('en-ZA', { minimumFractionDigits: 2 })}`,
            paymentDate: fmtDateLong(data.date),
            paymentDescription: data.description || undefined,
            allocations: allocatedInvoicesInfo,
            companyName: divRow?.name || 'Playhouse Media Group',
            primaryColor: '#1d4ed8',
            websiteUrl: billingConfig?.divisionWebsite || undefined,
            logoUrl: billingConfig?.logoUrl || undefined,
            portalUrl,
          };

          const React = await import('react');
          await emailClient({
            to: client.email!,
            subject: `Payment Receipt Confirmation: Thank you for your payment`,
            react: React.createElement(PaymentThankYouEmail, emailProps),
            replyTo: DEFAULT_REPLY_TO,
          });
        }
      } catch (mailErr) {
        console.error('Failed to send Payment Thank You email:', mailErr);
      }
    }

    return { success: true };
  } catch (err) {
    console.error('Failed to record client payment:', err);
    return { error: 'Failed to record payment. Please check inputs and try again.' };
  }
}

/**
 * ── adjustClientPayment ────────────────────────────────────────────────────────
 * Adjusts a payment amount.
 * - If adjusted DOWN: Applies LIFO reverse-spread to strip allocations from the newest invoices.
 * - If adjusted UP: Applies FIFO spread to allocate the extra funds to the oldest unpaid invoices.
 */
export async function adjustClientPayment(
  incomeId: string,
  newAmount: number,
): Promise<{ error?: string; success?: boolean }> {
  const session = await getSessionOrRedirect();
  if (!hasSessionRole(session, 'admin')) {
    return { error: 'Unauthorized: Admin role required.' };
  }

  try {
    const validation = AdjustPaymentSchema.safeParse({ incomeId, newAmount });
    if (!validation.success) {
      return { error: validation.error.issues[0]?.message ?? 'Invalid adjustment parameters' };
    }
    const db = getDb();

    const result = await db.transaction(async (tx) => {
      // 1. Lock original income record
      const [payment] = await tx.select().from(income).where(eq(income.id, incomeId)).for('update');

      if (!payment) throw new PaymentValidationError('Payment not found.');
      const oldAmount = parseFloat(payment.amount);
      if (oldAmount === newAmount) return { noop: true };

      // 2. Check period lock against payment date
      if (await isPeriodClosed(payment.date)) {
        const minDate = await getMinAllowedDate();
        throw new PaymentValidationError(getMinDateErrorMessage(minDate));
      }

      // 3. Execute allocation adjustments atomically inside transaction
      if (newAmount < oldAmount) {
        // ── DOWNWARD ADJUSTMENT (LIFO) ──
        let reductionNeeded = oldAmount - newAmount;

        const allocations = await tx
          .select({
            id: paymentAllocations.id,
            invoiceId: paymentAllocations.invoiceId,
            amount: paymentAllocations.amount,
          })
          .from(paymentAllocations)
          .innerJoin(invoices, eq(invoices.id, paymentAllocations.invoiceId))
          .where(eq(paymentAllocations.incomeId, incomeId))
          .orderBy(desc(invoices.invoiceDate));

        for (const alloc of allocations) {
          if (reductionNeeded <= 0) break;

          const allocAmount = parseFloat(alloc.amount);

          if (allocAmount <= reductionNeeded) {
            await tx.delete(paymentAllocations).where(eq(paymentAllocations.id, alloc.id));
            reductionNeeded -= allocAmount;
            await recalculateInvoiceStatus(alloc.invoiceId, undefined, tx);
          } else {
            const newAllocAmount = allocAmount - reductionNeeded;
            reductionNeeded = 0;

            await tx
              .update(paymentAllocations)
              .set({ amount: String(newAllocAmount) })
              .where(eq(paymentAllocations.id, alloc.id));

            await recalculateInvoiceStatus(alloc.invoiceId, undefined, tx);
          }
        }
      } else {
        // ── UPWARD ADJUSTMENT (FIFO) ──
        let increaseAvailable = newAmount - oldAmount;

        const unpaidInvoices = await getClientOutstandingInvoicesInternal(payment.clientId, tx);

        for (const inv of unpaidInvoices) {
          if (increaseAvailable <= 0) break;

          const outstanding = inv.outstanding;
          if (outstanding <= 0) continue;

          const [existingAlloc] = await tx
            .select()
            .from(paymentAllocations)
            .where(
              and(
                eq(paymentAllocations.incomeId, incomeId),
                eq(paymentAllocations.invoiceId, inv.id),
              ),
            )
            .limit(1);

          const extraAllocAmount = Math.min(outstanding, increaseAvailable);
          increaseAvailable -= extraAllocAmount;

          if (existingAlloc) {
            const currentAllocVal = parseFloat(existingAlloc.amount);
            await tx
              .update(paymentAllocations)
              .set({ amount: String(currentAllocVal + extraAllocAmount) })
              .where(eq(paymentAllocations.id, existingAlloc.id));
          } else {
            await tx.insert(paymentAllocations).values({
              incomeId,
              invoiceId: inv.id,
              amount: String(extraAllocAmount),
            });
          }

          await recalculateInvoiceStatus(inv.id, incomeId, tx);
        }
      }

      // Update the parent income cash amount
      await tx
        .update(income)
        .set({ amount: String(newAmount) })
        .where(eq(income.id, incomeId));

      // 4. Update journal entries to reflect new amount atomically
      const journalResult = await updatePaymentJournalEntries({
        incomeId,
        newAmount,
        date: payment.date,
        description: payment.description || 'Payment adjusted',
        divisionId: payment.divisionId,
        tx,
      });
      if (journalResult.error) {
        throw new Error(`Payment journal update failed: ${journalResult.error}`);
      }

      return { noop: false };
    });

    if (result.noop) return { success: true };

    // 5. Revalidate cache
    revalidatePath('/billing/invoices');
    revalidatePath('/billing/payments');
    revalidatePath('/dashboard');
    revalidatePath('/accounting/journals');
    revalidatePath('/accounting/trial-balance');
    revalidatePath('/accounting/general-ledger');
    revalidatePath('/accounting/profit-and-loss');

    return { success: true };
  } catch (err) {
    if (err instanceof PaymentValidationError) {
      return { error: err.message };
    }
    console.error('Failed to adjust client payment:', err);
    return { error: 'Failed to adjust payment.' };
  }
}

/**
 * Helper to fetch client's outstanding invoices (internally bypasses auth redirect overhead)
 */
async function getClientOutstandingInvoicesInternal(clientId: string, tx?: any) {
  const db = tx || getDb();
  const rows = await db
    .select({
      id: invoices.id,
      documentNumber: invoices.documentNumber,
      invoiceDate: invoices.invoiceDate,
      total: invoices.total,
      allocatedAmount: sql<string>`(
        COALESCE(SUM(${paymentAllocations.amount}), 0)
        +
        COALESCE((SELECT SUM(amount) FROM credit_applications WHERE invoice_id = ${invoices.id}), 0)
      )::text`,
    })
    .from(invoices)
    .leftJoin(paymentAllocations, eq(paymentAllocations.invoiceId, invoices.id))
    .where(
      and(
        eq(invoices.clientId, clientId),
        sql`${invoices.status} IN ('issued', 'partially_paid', 'overdue')`,
      ),
    )
    .groupBy(invoices.id, invoices.documentNumber, invoices.invoiceDate, invoices.total)
    .orderBy(asc(invoices.invoiceDate));

  return rows.map((r: any) => {
    const total = parseFloat(r.total);
    const allocated = parseFloat(r.allocatedAmount);
    return {
      id: r.id,
      total,
      outstanding: Math.max(0, total - allocated),
    };
  });
}

/**
 * Helper to recalculate invoice status, paidAt date and link based on its remaining allocations
 */
async function recalculateInvoiceStatus(invoiceId: string, currentIncomeId?: string, tx?: any) {
  const db = tx || getDb();

  // Sum allocations and credit applications for this invoice
  const [[sumAgg], [creditAgg], [invoiceRow]] = await Promise.all([
    db
      .select({ sum: sql<string>`coalesce(sum(${paymentAllocations.amount}), 0)` })
      .from(paymentAllocations)
      .where(eq(paymentAllocations.invoiceId, invoiceId)),
    db
      .select({ sum: sql<string>`coalesce(sum(${creditApplications.amount}), 0)` })
      .from(creditApplications)
      .where(eq(creditApplications.invoiceId, invoiceId)),
    db
      .select({ total: invoices.total, writeOffAmount: invoices.writeOffAmount })
      .from(invoices)
      .where(eq(invoices.id, invoiceId)),
  ]);

  if (invoiceRow) {
    const invoiceTotal = parseFloat(invoiceRow.total);
    const writeOffAmount = parseFloat(invoiceRow.writeOffAmount || '0');
    const totalAllocated = parseFloat(sumAgg?.sum ?? '0') + parseFloat(creditAgg?.sum ?? '0');

    if (totalAllocated >= invoiceTotal - 0.005) {
      await db
        .update(invoices)
        .set({
          status: 'paid',
          paidAt: new Date(),
          incomeId: currentIncomeId ?? null,
          updatedAt: new Date(),
        })
        .where(eq(invoices.id, invoiceId));
    } else if (writeOffAmount > 0 && totalAllocated + writeOffAmount >= invoiceTotal - 0.005) {
      await db
        .update(invoices)
        .set({
          status: 'written_off',
          paidAt: null,
          incomeId: null,
          updatedAt: new Date(),
        })
        .where(eq(invoices.id, invoiceId));
    } else if (totalAllocated > 0) {
      await db
        .update(invoices)
        .set({
          status: 'partially_paid',
          paidAt: null,
          incomeId: null,
          updatedAt: new Date(),
        })
        .where(eq(invoices.id, invoiceId));
    } else {
      await db
        .update(invoices)
        .set({
          status: 'issued',
          paidAt: null,
          incomeId: null,
          updatedAt: new Date(),
        })
        .where(eq(invoices.id, invoiceId));
    }
  }
}

/**
 * ── updateClientPayment ────────────────────────────────────────────────────────
 * Transactionally updates a payment record (amount, description, date, client, division)
 * and applies cascading invoice status updates:
 * - Client Changed: deletes old client allocations and spreads to new client's outstanding invoices (FIFO).
 * - Amount Changed: adjusts current allocations up (FIFO) or down (LIFO).
 */
export async function updateClientPayment(
  id: string,
  data: {
    date: string;
    divisionId: string;
    clientId: string;
    description: string;
    amount: number;
    allocations?: PaymentAllocationInput[];
  },
): Promise<{ error?: string; success?: boolean }> {
  const session = await getSessionOrRedirect();
  if (!hasSessionRole(session, 'admin')) {
    return { error: 'Unauthorized: Admin role required.' };
  }

  try {
    if (!Number.isFinite(data.amount) || data.amount <= 0) {
      return { error: 'Payment amount must be greater than zero.' };
    }

    const db = getDb();
    const today = getSASTToday();
    if (data.date > today) return { error: 'Payment date cannot be in the future.' };

    await db.transaction(async (tx) => {
      // 1. Lock existing payment/income record
      const [existing] = await tx.select().from(income).where(eq(income.id, id)).for('update');
      if (!existing) throw new PaymentValidationError('Payment record not found.');

      // 2. Validate period locks
      if (await isPeriodClosed(existing.date)) {
        throw new PaymentValidationError('Cannot update payments in a closed financial period.');
      }
      if (await isPeriodClosed(data.date)) {
        const minDate = await getMinAllowedDate();
        throw new PaymentValidationError(getMinDateErrorMessage(minDate));
      }

      const oldClientId = existing.clientId;
      const oldAmount = parseFloat(existing.amount);
      const newAmount = data.amount;

      // 3. Handle allocations update atomically inside transaction
      if (data.allocations) {
        const cleanAllocs = data.allocations
          .map((a) => ({ invoiceId: a.invoiceId, amount: Number(a.amount) || 0 }))
          .filter((a) => a.amount > 0);

        const totalAllocated = cleanAllocs.reduce((sum, a) => sum + a.amount, 0);
        if (totalAllocated > newAmount + 0.01) {
          throw new PaymentValidationError('Total allocations exceed the updated payment amount.');
        }

        const oldAllocations = await tx
          .select({ invoiceId: paymentAllocations.invoiceId })
          .from(paymentAllocations)
          .where(eq(paymentAllocations.incomeId, id));

        await tx.delete(paymentAllocations).where(eq(paymentAllocations.incomeId, id));

        for (const alloc of oldAllocations) {
          await recalculateInvoiceStatus(alloc.invoiceId, undefined, tx);
        }

        for (const alloc of cleanAllocs) {
          const [invoiceRow] = await tx
            .select({
              id: invoices.id,
              total: invoices.total,
              clientId: invoices.clientId,
              divisionId: invoices.divisionId,
              documentNumber: invoices.documentNumber,
            })
            .from(invoices)
            .where(eq(invoices.id, alloc.invoiceId))
            .for('update');

          if (!invoiceRow) {
            throw new PaymentValidationError('Invoice not found for allocation.');
          }
          if (invoiceRow.clientId !== data.clientId || invoiceRow.divisionId !== data.divisionId) {
            throw new PaymentValidationError(
              `Invoice ${invoiceRow.documentNumber} does not match the payment client or division.`,
            );
          }

          const [[sumAggBefore], [creditAggBefore]] = await Promise.all([
            tx
              .select({ sum: sql<string>`coalesce(sum(${paymentAllocations.amount}), 0)` })
              .from(paymentAllocations)
              .where(eq(paymentAllocations.invoiceId, alloc.invoiceId)),
            tx
              .select({ sum: sql<string>`coalesce(sum(${creditApplications.amount}), 0)` })
              .from(creditApplications)
              .where(eq(creditApplications.invoiceId, alloc.invoiceId)),
          ]);

          const allocatedBefore =
            parseFloat(sumAggBefore?.sum ?? '0') + parseFloat(creditAggBefore?.sum ?? '0');
          const outstandingBefore = Math.max(0, parseFloat(invoiceRow.total) - allocatedBefore);
          if (alloc.amount > outstandingBefore + 0.01) {
            throw new PaymentValidationError(
              `Allocation for ${invoiceRow.documentNumber} exceeds remaining invoice balance.`,
            );
          }

          await tx.insert(paymentAllocations).values({
            incomeId: id,
            invoiceId: alloc.invoiceId,
            amount: String(alloc.amount),
          });

          await recalculateInvoiceStatus(alloc.invoiceId, id, tx);
        }
      } else if (oldClientId !== data.clientId) {
        if (oldClientId) {
          const oldAllocations = await tx
            .select({ invoiceId: paymentAllocations.invoiceId })
            .from(paymentAllocations)
            .where(eq(paymentAllocations.incomeId, id));

          await tx.delete(paymentAllocations).where(eq(paymentAllocations.incomeId, id));

          for (const alloc of oldAllocations) {
            await recalculateInvoiceStatus(alloc.invoiceId, undefined, tx);
          }
        }

        if (data.clientId) {
          let remainingToAllocate = newAmount;
          const unpaidInvoices = await getClientOutstandingInvoicesInternal(data.clientId, tx);

          for (const inv of unpaidInvoices) {
            if (remainingToAllocate <= 0) break;
            const allocAmount = Math.min(inv.outstanding, remainingToAllocate);
            remainingToAllocate -= allocAmount;

            await tx.insert(paymentAllocations).values({
              incomeId: id,
              invoiceId: inv.id,
              amount: String(allocAmount),
            });

            await recalculateInvoiceStatus(inv.id, id, tx);
          }
        }
      } else if (data.clientId && newAmount !== oldAmount) {
        if (newAmount < oldAmount) {
          let reductionNeeded = oldAmount - newAmount;

          const allocations = await tx
            .select({
              id: paymentAllocations.id,
              invoiceId: paymentAllocations.invoiceId,
              amount: paymentAllocations.amount,
            })
            .from(paymentAllocations)
            .innerJoin(invoices, eq(invoices.id, paymentAllocations.invoiceId))
            .where(eq(paymentAllocations.incomeId, id))
            .orderBy(desc(invoices.invoiceDate));

          for (const alloc of allocations) {
            if (reductionNeeded <= 0) break;
            const allocAmount = parseFloat(alloc.amount);

            if (allocAmount <= reductionNeeded) {
              await tx.delete(paymentAllocations).where(eq(paymentAllocations.id, alloc.id));
              reductionNeeded -= allocAmount;
              await recalculateInvoiceStatus(alloc.invoiceId, undefined, tx);
            } else {
              const newAllocAmount = allocAmount - reductionNeeded;
              reductionNeeded = 0;
              await tx
                .update(paymentAllocations)
                .set({ amount: String(newAllocAmount) })
                .where(eq(paymentAllocations.id, alloc.id));
              await recalculateInvoiceStatus(alloc.invoiceId, undefined, tx);
            }
          }
        } else {
          let increaseAvailable = newAmount - oldAmount;
          const unpaidInvoices = await getClientOutstandingInvoicesInternal(data.clientId, tx);

          for (const inv of unpaidInvoices) {
            if (increaseAvailable <= 0) break;
            const outstanding = inv.outstanding;
            if (outstanding <= 0) continue;

            const [existingAlloc] = await tx
              .select()
              .from(paymentAllocations)
              .where(
                and(eq(paymentAllocations.incomeId, id), eq(paymentAllocations.invoiceId, inv.id)),
              )
              .limit(1);

            const extraAllocAmount = Math.min(outstanding, increaseAvailable);
            increaseAvailable -= extraAllocAmount;

            if (existingAlloc) {
              const currentAllocVal = parseFloat(existingAlloc.amount);
              await tx
                .update(paymentAllocations)
                .set({ amount: String(currentAllocVal + extraAllocAmount) })
                .where(eq(paymentAllocations.id, existingAlloc.id));
            } else {
              await tx.insert(paymentAllocations).values({
                incomeId: id,
                invoiceId: inv.id,
                amount: String(extraAllocAmount),
              });
            }

            await recalculateInvoiceStatus(inv.id, id, tx);
          }
        }
      }

      // 4. Update core payment/income row
      const finalDescription = data.description.trim() || 'Payment received';

      await tx
        .update(income)
        .set({
          date: data.date,
          divisionId: data.divisionId,
          clientId: data.clientId,
          description: finalDescription,
          amount: String(newAmount),
          updatedAt: new Date(),
        })
        .where(eq(income.id, id));

      // 5. Update journal entries atomically
      const journalResult = await updatePaymentJournalEntries({
        incomeId: id,
        newAmount,
        date: data.date,
        description: finalDescription,
        divisionId: data.divisionId,
        tx,
      });
      if (journalResult.error) {
        throw new Error(`Payment journal update failed: ${journalResult.error}`);
      }
    });

    // 6. Revalidate cache
    revalidatePath('/billing/payments');
    revalidatePath('/billing/invoices');
    revalidatePath('/dashboard');
    revalidatePath('/accounting/journals');
    revalidatePath('/accounting/trial-balance');
    revalidatePath('/accounting/general-ledger');
    revalidatePath('/accounting/profit-and-loss');

    return { success: true };
  } catch (err) {
    if (err instanceof PaymentValidationError) {
      return { error: err.message };
    }
    console.error('Failed to update client payment:', err);
    return { error: 'Failed to update payment record.' };
  }
}

/**
 * ── deleteClientPayment ────────────────────────────────────────────────────────
 * Wraps the existing deleteIncome function to securely delete a payment,
 * clear allocations, and recalculate invoice statuses.
 */
export async function deleteClientPayment(id: string): Promise<{ error?: string }> {
  return deleteIncome(id);
}

/**
 * ── getClientOutstandingInvoicesForEdit ───────────────────────────────────────────────
 * Fetches all invoices for a client that are unpaid or partially paid, plus any invoices
 * that are currently allocated to the specified payment, adjusting their outstanding balances.
 */
export async function getClientOutstandingInvoicesForEdit(
  clientId: string,
  currentPaymentId: string,
) {
  await getSessionOrRedirect();

  try {
    const db = getDb();

    // 1. Fetch outstanding invoices
    const unpaidInvoices = await getClientOutstandingInvoices(clientId);

    // 2. Fetch allocations for the current payment
    const currentAllocations = await db
      .select({
        id: paymentAllocations.id,
        invoiceId: paymentAllocations.invoiceId,
        amount: paymentAllocations.amount,
        invoiceNumber: invoices.documentNumber,
        invoiceDate: invoices.invoiceDate,
        dueDate: invoices.dueDate,
        total: invoices.total,
        divisionId: invoices.divisionId,
      })
      .from(paymentAllocations)
      .innerJoin(invoices, eq(invoices.id, paymentAllocations.invoiceId))
      .where(eq(paymentAllocations.incomeId, currentPaymentId));

    // 3. Create a map of unpaid invoices for quick lookup
    const unpaidMap = new Map<string, (typeof unpaidInvoices)[0]>();
    for (const inv of unpaidInvoices) {
      unpaidMap.set(inv.id, inv);
    }

    // 4. Merge current allocations into unpaid invoices list
    for (const alloc of currentAllocations) {
      const allocatedAmount = parseFloat(alloc.amount);
      const existingUnpaid = unpaidMap.get(alloc.invoiceId);

      if (existingUnpaid) {
        existingUnpaid.outstanding = parseFloat(
          (existingUnpaid.outstanding + allocatedAmount).toFixed(2),
        );
      } else {
        unpaidInvoices.push({
          id: alloc.invoiceId,
          documentNumber: alloc.invoiceNumber,
          invoiceDate: alloc.invoiceDate,
          dueDate: alloc.dueDate,
          total: parseFloat(alloc.total),
          allocated: 0,
          outstanding: allocatedAmount,
          divisionId: alloc.divisionId,
        });
      }
    }

    return unpaidInvoices.sort((a, b) => a.invoiceDate.localeCompare(b.invoiceDate));
  } catch (err) {
    console.error('Failed to fetch client outstanding invoices for edit:', err);
    throw new Error('Failed to load invoices.');
  }
}

/**
 * ── getClientCreditBalanceForEdit ─────────────────────────────────────────────────────
 * Calculates the unallocated credit balance for a client excluding the specified payment.
 */
export async function getClientCreditBalanceForEdit(
  clientId: string,
  currentPaymentId: string,
): Promise<number> {
  await getSessionOrRedirect();

  try {
    const db = getDb();

    // 1. Sum active credit notes that did not originate from this payment
    const [creditAgg] = await db
      .select({
        total: sql<string>`coalesce(sum(${creditNotes.amountRemaining}), 0)`,
      })
      .from(creditNotes)
      .where(
        and(
          eq(creditNotes.clientId, clientId),
          sql`${creditNotes.status} IN ('active', 'partially_applied')`,
          sql`${creditNotes.amountRemaining} > 0`,
          sql`(${creditNotes.originalPaymentId} IS NULL OR ${creditNotes.originalPaymentId} != ${currentPaymentId})`,
        ),
      );

    const creditNoteBalance = parseFloat(creditAgg?.total ?? '0');

    // 2. Fetch payments that already have an associated credit note
    const paymentsWithCreditNotes = await db
      .select({ paymentId: creditNotes.originalPaymentId })
      .from(creditNotes)
      .where(
        and(eq(creditNotes.clientId, clientId), sql`${creditNotes.originalPaymentId} IS NOT NULL`),
      );

    const excludedPaymentIds = Array.from(
      new Set([
        currentPaymentId,
        ...paymentsWithCreditNotes
          .map((p) => p.paymentId)
          .filter((id): id is string => Boolean(id)),
      ]),
    );

    // 3. Legacy income excluding current payment and payments tied to credit notes
    const [incomeAgg] = await db
      .select({ totalPaid: sql<string>`coalesce(sum(${income.amount}), 0)` })
      .from(income)
      .where(and(eq(income.clientId, clientId), notInArray(income.id, excludedPaymentIds)));

    // 4. Legacy allocations excluding current payment and credit-note-tied payments
    const [allocationAgg] = await db
      .select({ totalAllocated: sql<string>`coalesce(sum(${paymentAllocations.amount}), 0)` })
      .from(paymentAllocations)
      .innerJoin(invoices, eq(invoices.id, paymentAllocations.invoiceId))
      .where(
        and(
          eq(invoices.clientId, clientId),
          notInArray(paymentAllocations.incomeId, excludedPaymentIds),
        ),
      );

    const totalPaid = parseFloat(incomeAgg?.totalPaid ?? '0');
    const totalAllocated = parseFloat(allocationAgg?.totalAllocated ?? '0');
    const legacyBalance = Math.max(0, totalPaid - totalAllocated);

    return Number((creditNoteBalance + legacyBalance).toFixed(2));
  } catch (err) {
    console.error('Failed to calculate client credit balance for edit:', err);
    return 0;
  }
}

async function enrichIncomeWithAllocations(incomeData: any[]) {
  const { getDb, paymentAllocations, creditApplications, creditNotes, invoices, sql } =
    await import('@pmg/db');
  const db = getDb();
  const incomeIds = incomeData.map((i) => i.id);

  let allocationSums: { incomeId: string; sum: string }[] = [];
  let creditAppSums: { incomeId: string | null; sum: string }[] = [];
  let directAllocs: { incomeId: string; invoiceNumber: string }[] = [];
  let creditAllocs: { incomeId: string | null; invoiceNumber: string; creditNoteNumber: string }[] =
    [];

  if (incomeIds.length > 0) {
    const { inArray, and, eq } = await import('drizzle-orm');
    [allocationSums, creditAppSums, directAllocs, creditAllocs] = await Promise.all([
      db
        .select({
          incomeId: paymentAllocations.incomeId,
          sum: sql<string>`sum(${paymentAllocations.amount})`,
        })
        .from(paymentAllocations)
        .where(inArray(paymentAllocations.incomeId, incomeIds))
        .groupBy(paymentAllocations.incomeId),
      db
        .select({
          incomeId: creditNotes.originalPaymentId,
          sum: sql<string>`sum(${creditApplications.amount})`,
        })
        .from(creditApplications)
        .innerJoin(creditNotes, eq(creditNotes.id, creditApplications.creditNoteId))
        .where(
          and(
            inArray(creditNotes.originalPaymentId, incomeIds),
            sql`${creditNotes.status} != 'void'`,
          ),
        )
        .groupBy(creditNotes.originalPaymentId),
      db
        .select({
          incomeId: paymentAllocations.incomeId,
          invoiceNumber: invoices.documentNumber,
        })
        .from(paymentAllocations)
        .innerJoin(invoices, eq(invoices.id, paymentAllocations.invoiceId))
        .where(inArray(paymentAllocations.incomeId, incomeIds)),
      db
        .select({
          incomeId: creditNotes.originalPaymentId,
          invoiceNumber: invoices.documentNumber,
          creditNoteNumber: creditNotes.documentNumber,
        })
        .from(creditApplications)
        .innerJoin(creditNotes, eq(creditNotes.id, creditApplications.creditNoteId))
        .innerJoin(invoices, eq(invoices.id, creditApplications.invoiceId))
        .where(
          and(
            inArray(creditNotes.originalPaymentId, incomeIds),
            sql`${creditNotes.status} != 'void'`,
          ),
        ),
    ]);
  }

  const allocMap = new Map<string, number>();
  for (const row of allocationSums) {
    allocMap.set(row.incomeId, parseFloat(row.sum));
  }
  for (const row of creditAppSums) {
    if (row.incomeId) {
      allocMap.set(row.incomeId, (allocMap.get(row.incomeId) ?? 0) + parseFloat(row.sum));
    }
  }

  const invoiceAllocMap = new Map<string, { invoiceNumber: string; creditNoteNumber?: string }[]>();
  for (const row of directAllocs) {
    if (!invoiceAllocMap.has(row.incomeId)) {
      invoiceAllocMap.set(row.incomeId, []);
    }
    invoiceAllocMap.get(row.incomeId)!.push({ invoiceNumber: row.invoiceNumber });
  }
  for (const row of creditAllocs) {
    if (row.incomeId) {
      if (!invoiceAllocMap.has(row.incomeId)) {
        invoiceAllocMap.set(row.incomeId, []);
      }
      invoiceAllocMap.get(row.incomeId)!.push({
        invoiceNumber: row.invoiceNumber,
        creditNoteNumber: row.creditNoteNumber,
      });
    }
  }

  return incomeData.map((r) => {
    const amount = parseFloat(r.amount);
    const allocated = allocMap.get(r.id) ?? 0;
    return {
      id: r.id,
      date: r.date,
      divisionId: r.divisionId,
      divisionName: r.divisionName,
      clientName: r.clientName ?? 'General / Non-Client',
      clientId: r.clientId,
      description: r.description ?? '',
      amount,
      allocated,
      credit: Math.max(0, amount - allocated),
      allocations: invoiceAllocMap.get(r.id) ?? [],
    };
  });
}

export async function getCreditApplicationsForPeriod(params: {
  month?: string; // YYYY-MM
  year?: number;
  divisionId?: string;
}) {
  const { getDb, creditApplications, creditNotes, invoices, clients, divisions, eq, sql, and } =
    await import('@pmg/db');
  const db = getDb();

  const conditions = [sql`${creditNotes.status} != 'void'`];
  if (params.month) {
    conditions.push(sql`TO_CHAR(${creditApplications.appliedAt}, 'YYYY-MM') = ${params.month}`);
  }
  if (params.year) {
    conditions.push(sql`EXTRACT(YEAR FROM ${creditApplications.appliedAt}) = ${params.year}`);
  }
  if (params.divisionId) {
    conditions.push(eq(invoices.divisionId, params.divisionId));
  }

  const rows = await db
    .select({
      id: creditApplications.id,
      amount: creditApplications.amount,
      appliedAt: creditApplications.appliedAt,
      creditNoteId: creditNotes.id,
      creditNoteNumber: creditNotes.documentNumber,
      originalPaymentId: creditNotes.originalPaymentId,
      invoiceId: invoices.id,
      invoiceNumber: invoices.documentNumber,
      clientId: clients.id,
      clientName: clients.name,
      divisionId: divisions.id,
      divisionName: divisions.name,
    })
    .from(creditApplications)
    .innerJoin(creditNotes, eq(creditNotes.id, creditApplications.creditNoteId))
    .innerJoin(invoices, eq(invoices.id, creditApplications.invoiceId))
    .leftJoin(clients, eq(clients.id, invoices.clientId))
    .innerJoin(divisions, eq(divisions.id, invoices.divisionId))
    .where(and(...conditions))
    .orderBy(sql`${creditApplications.appliedAt} DESC`);

  return rows.map((ca) => ({
    id: ca.id,
    date: new Date(ca.appliedAt).toISOString().split('T')[0]!,
    divisionId: ca.divisionId,
    divisionName: ca.divisionName,
    clientName: ca.clientName ?? 'General / Non-Client',
    clientId: ca.clientId,
    description: `Credit Note ${ca.creditNoteNumber} applied to ${ca.invoiceNumber}`,
    amount: parseFloat(ca.amount),
    allocated: parseFloat(ca.amount),
    credit: 0,
    type: 'credit_application' as const,
    method: 'Credit Note',
    invoiceId: ca.invoiceId,
    creditNoteId: ca.creditNoteId,
    originalPaymentId: ca.originalPaymentId,
    allocations: [
      {
        invoiceNumber: ca.invoiceNumber,
        creditNoteNumber: ca.creditNoteNumber,
      },
    ],
  }));
}

export async function fetchPaymentsByMonth(year: number, month: number, divisionId?: string) {
  const { getAllIncome } = await import('@pmg/db');
  const { getClosedPeriodsFromDates } = await import('@/lib/date-rules');

  const monthStr = `${year}-${month.toString().padStart(2, '0')}`;
  const incomeResult = await getAllIncome(
    { year, month: monthStr, divisionId },
    { page: 1, pageSize: 1000 },
  );

  const payments = await enrichIncomeWithAllocations(incomeResult.data);
  const creditEntries = await getCreditApplicationsForPeriod({ month: monthStr, divisionId });
  const allPayments = [...payments, ...creditEntries].sort((a, b) => b.date.localeCompare(a.date));
  const closedPeriods = await getClosedPeriodsFromDates(allPayments.map((p) => p.date));

  return { data: allPayments, closedPeriods };
}

export async function fetchPaymentsByYear(year: number, divisionId?: string) {
  const { getAllIncome } = await import('@pmg/db');
  const { getClosedPeriodsFromDates } = await import('@/lib/date-rules');

  const incomeResult = await getAllIncome({ year, divisionId }, { page: 1, pageSize: 5000 });

  const payments = await enrichIncomeWithAllocations(incomeResult.data);
  const creditEntries = await getCreditApplicationsForPeriod({ year, divisionId });
  const allPayments = [...payments, ...creditEntries].sort((a, b) => b.date.localeCompare(a.date));
  const closedPeriods = await getClosedPeriodsFromDates(allPayments.map((p) => p.date));

  return { data: allPayments, closedPeriods };
}
