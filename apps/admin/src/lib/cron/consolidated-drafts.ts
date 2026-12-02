import 'server-only';

import React from 'react';
import { revalidatePath } from 'next/cache';
import {
  getDb,
  clients,
  divisions,
  divisionBillingSettings,
  projectScheduleEntries,
  invoices,
  billingLineItems,
  emailAuditLog,
  user,
  eq,
  and,
  inArray,
  sql,
  addDays,
  getNextDocumentNumber,
} from '@pmg/db';
import {
  createEmailClient,
  PRIMARY_DIGEST_EMAIL,
  resolveDefaultFromEmail,
  resolveResendApiKey,
} from '@pmg/emails';
import { getSASTToday, getEndOfMonth, formatZAR, fmtDate } from '@/lib/format';

export interface ConsolidatedDraftsOptions {
  asOfDate?: string;
  force?: boolean;
}

export interface GeneratedConsolidatedDraft {
  invoiceId: string;
  documentNumber: string;
  clientId: string;
  clientName: string;
  divisionId: string;
  divisionName: string;
  projectCount: number;
  total: string;
}

export interface ConsolidatedDraftsResult {
  success: boolean;
  skipped?: boolean;
  reason?: string;
  date: string;
  period: string;
  generatedCount: number;
  drafts: GeneratedConsolidatedDraft[];
  emailSent: boolean;
  emailSkippedReason?: string;
  errors: string[];
}

interface BillableGroup {
  clientId: string;
  clientName: string;
  divisionId: string;
  divisionName: string;
  projectIds: string[];
}

function parseDecimalScale2(value: string | number | null | undefined): number {
  const str = String(value ?? '').trim();
  const match = /^(-)?(\d+)(?:\.(\d+))?$/.exec(str);
  if (!match) return 0;
  const sign = match[1] ? -1 : 1;
  const intPart = Number(match[2] ?? '0');
  const fracRaw = match[3] ?? '';
  const fracPadded = (fracRaw + '000').slice(0, 3);
  let scaled = intPart * 100 + Number(fracPadded.slice(0, 2));
  if (Number(fracPadded[2]) >= 5) {
    scaled += 1;
  }
  return sign * scaled;
}

function calcLineTotalCents(
  quantity: string | number | null | undefined,
  unitPrice: string | number,
): { quantityStr: string; unitPriceStr: string; lineTotalCents: number } {
  const rawQtyScaled = parseDecimalScale2(quantity);
  const qtyScaled = rawQtyScaled > 0 ? rawQtyScaled : 100;
  const priceCents = parseDecimalScale2(unitPrice);
  const lineTotalCents = Math.floor((qtyScaled * priceCents + 50) / 100);
  const qtyNum = qtyScaled / 100;
  const quantityStr = Number.isInteger(qtyNum) ? String(qtyNum) : qtyNum.toFixed(2);
  const unitPriceStr = (priceCents / 100).toFixed(2);
  return { quantityStr, unitPriceStr, lineTotalCents };
}

/**
 * Generates month-end Draft consolidated invoices (1 per active `monthly_consolidated`
 * client + division) for `ready_to_bill` projects in the current `YYYY-MM` period,
 * using `FOR UPDATE` row locking to prevent double-billing.
 *
 * Self-guards so it only runs on the last calendar day of the month in SAST
 * unless `options.force` is true. Sends 1 idempotent summary email to
 * `PRIMARY_DIGEST_EMAIL` with direct review links.
 */
export async function generateConsolidatedDraftInvoices(
  options?: ConsolidatedDraftsOptions,
): Promise<ConsolidatedDraftsResult> {
  const todayStr = options?.asOfDate || getSASTToday();
  const currentPeriod = todayStr.slice(0, 7);
  const eomStr = getEndOfMonth(todayStr);

  if (!options?.force && todayStr !== eomStr) {
    return {
      success: true,
      skipped: true,
      reason: `Not end of month (${todayStr} !== ${eomStr}).`,
      date: todayStr,
      period: currentPeriod,
      generatedCount: 0,
      drafts: [],
      emailSent: false,
      errors: [],
    };
  }

  const db = getDb();

  const candidateRows = await db
    .select({
      projectId: projectScheduleEntries.id,
      clientId: projectScheduleEntries.clientId,
      projectDivisionId: projectScheduleEntries.divisionId,
      clientDivisionId: clients.divisionId,
      clientName: clients.name,
      clientBusinessName: clients.businessName,
      divisionName: divisions.name,
    })
    .from(projectScheduleEntries)
    .innerJoin(clients, eq(projectScheduleEntries.clientId, clients.id))
    .leftJoin(
      divisions,
      eq(divisions.id, sql`COALESCE(${projectScheduleEntries.divisionId}, ${clients.divisionId})`),
    )
    .where(
      and(
        eq(clients.isActive, true),
        eq(clients.billingMode, 'monthly_consolidated'),
        eq(projectScheduleEntries.billingStatus, 'ready_to_bill'),
        eq(projectScheduleEntries.billingPeriod, currentPeriod),
        sql`${projectScheduleEntries.invoiceId} IS NULL`,
        sql`${projectScheduleEntries.billableAmount} IS NOT NULL`,
        sql`${projectScheduleEntries.billableAmount}::numeric > 0`,
      ),
    );

  if (candidateRows.length === 0) {
    return {
      success: true,
      date: todayStr,
      period: currentPeriod,
      generatedCount: 0,
      drafts: [],
      emailSent: false,
      errors: [],
    };
  }

  const groupsMap = new Map<string, BillableGroup>();
  const errors: string[] = [];

  for (const row of candidateRows) {
    const effectiveDivisionId = row.projectDivisionId ?? row.clientDivisionId;
    const clientDisplay = row.clientBusinessName || row.clientName;
    if (!effectiveDivisionId) {
      errors.push(
        `Skipped project ${row.projectId} for ${clientDisplay}: missing division assignment.`,
      );
      continue;
    }

    const key = `${row.clientId}::${effectiveDivisionId}`;
    const existing = groupsMap.get(key);
    if (existing) {
      existing.projectIds.push(row.projectId);
    } else {
      groupsMap.set(key, {
        clientId: row.clientId,
        clientName: clientDisplay,
        divisionId: effectiveDivisionId,
        divisionName: row.divisionName || 'Playhouse Media Group',
        projectIds: [row.projectId],
      });
    }
  }

  const [adminUser] = await db.select({ id: user.id }).from(user).limit(1);
  const createdByUserId = adminUser?.id ?? 'system';

  const divisionIds = [...new Set(Array.from(groupsMap.values()).map((g) => g.divisionId))];
  const settingsRows =
    divisionIds.length > 0
      ? await db
          .select({
            divisionId: divisionBillingSettings.divisionId,
            paymentTermsDays: divisionBillingSettings.paymentTermsDays,
          })
          .from(divisionBillingSettings)
          .where(inArray(divisionBillingSettings.divisionId, divisionIds))
      : [];
  const termsByDivision = new Map(
    settingsRows.map((s) => [s.divisionId, s.paymentTermsDays ?? 30]),
  );

  const drafts: GeneratedConsolidatedDraft[] = [];
  const year = Number(todayStr.slice(0, 4));

  for (const group of groupsMap.values()) {
    try {
      const paymentTermsDays = termsByDivision.get(group.divisionId) ?? 30;
      const dueDate = addDays(todayStr, paymentTermsDays);

      const createdDraft = await db.transaction(async (tx) => {
        const [lockedClient] = await tx
          .select({
            id: clients.id,
            isActive: clients.isActive,
            billingMode: clients.billingMode,
            divisionId: clients.divisionId,
          })
          .from(clients)
          .where(eq(clients.id, group.clientId))
          .for('update');

        if (
          !lockedClient ||
          !lockedClient.isActive ||
          lockedClient.billingMode !== 'monthly_consolidated'
        ) {
          return null;
        }

        const rawLockedProjects = await tx
          .select()
          .from(projectScheduleEntries)
          .where(
            and(
              inArray(projectScheduleEntries.id, group.projectIds),
              eq(projectScheduleEntries.clientId, group.clientId),
              eq(projectScheduleEntries.billingStatus, 'ready_to_bill'),
              eq(projectScheduleEntries.billingPeriod, currentPeriod),
              sql`${projectScheduleEntries.invoiceId} IS NULL`,
              sql`${projectScheduleEntries.billableAmount} IS NOT NULL`,
              sql`${projectScheduleEntries.billableAmount}::numeric > 0`,
            ),
          )
          .for('update');

        const lockedProjects = rawLockedProjects.filter(
          (project) => (project.divisionId ?? lockedClient.divisionId) === group.divisionId,
        );

        if (lockedProjects.length === 0) {
          return null;
        }

        const preparedLines = lockedProjects.map((project, idx) => {
          const { quantityStr, unitPriceStr, lineTotalCents } = calcLineTotalCents(
            project.billableQuantity,
            project.billableAmount ?? '0',
          );
          const dateLabel =
            project.actualCompletionDate ?? project.submissionDate ?? project.closingDate;
          const descSuffix = project.description?.trim() || 'Project Services';

          return {
            projectId: project.id,
            sortOrder: idx,
            itemId: project.billingItemId ?? null,
            description: `[${dateLabel}] ${project.projectReference} — ${descSuffix}`,
            quantity: quantityStr,
            unitPrice: unitPriceStr,
            lineTotalCents,
            lineTotal: (lineTotalCents / 100).toFixed(2),
          };
        });

        const subtotalCents = preparedLines.reduce((sum, li) => sum + li.lineTotalCents, 0);
        if (subtotalCents <= 0) {
          return null;
        }

        const totalStr = (subtotalCents / 100).toFixed(2);
        const documentNumber = await getNextDocumentNumber(group.divisionId, 'invoice', year);

        const [inv] = await tx
          .insert(invoices)
          .values({
            divisionId: group.divisionId,
            clientId: group.clientId,
            documentNumber,
            status: 'draft',
            invoiceDate: todayStr,
            dueDate,
            reference: `Consolidated Billing — ${currentPeriod}`,
            billingPeriod: currentPeriod,
            subtotal: totalStr,
            discountType: null,
            discountValue: null,
            discountAmount: '0.00',
            vatEnabled: false,
            vatAmount: '0.00',
            total: totalStr,
            notes: `Auto-generated consolidated month-end draft for ${currentPeriod} (${lockedProjects.length} project${lockedProjects.length === 1 ? '' : 's'}). Review and issue when ready.`,
            createdBy: createdByUserId,
          })
          .returning({ id: invoices.id });

        if (!inv) {
          throw new Error(`Failed to insert draft invoice for ${group.clientName}.`);
        }

        await tx.insert(billingLineItems).values(
          preparedLines.map((li) => ({
            documentType: 'invoice' as const,
            documentId: inv.id,
            sortOrder: li.sortOrder,
            itemId: li.itemId,
            projectId: li.projectId,
            description: li.description,
            quantity: li.quantity,
            unitPrice: li.unitPrice,
            discountType: null,
            discountValue: null,
            discountAmount: '0.00',
            vatRate: '0',
            lineTotal: li.lineTotal,
          })),
        );

        const lockedIds = lockedProjects.map((p) => p.id);
        await tx
          .update(projectScheduleEntries)
          .set({
            billingStatus: 'invoiced',
            invoiceId: inv.id,
            invoicedAt: new Date(),
            updatedAt: new Date(),
          })
          .where(inArray(projectScheduleEntries.id, lockedIds));

        return {
          invoiceId: inv.id,
          documentNumber,
          clientId: group.clientId,
          clientName: group.clientName,
          divisionId: group.divisionId,
          divisionName: group.divisionName,
          projectCount: lockedProjects.length,
          total: totalStr,
        };
      });

      if (createdDraft) {
        drafts.push(createdDraft);
      }
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      console.error(
        `[CRON:CONSOLIDATED_DRAFTS] Failed for client ${group.clientId} (${group.divisionId}):`,
        err,
      );
      errors.push(`${group.clientName}: ${msg}`);
    }
  }

  let emailSent = false;
  let emailSkippedReason: string | undefined;

  if (drafts.length > 0) {
    try {
      const idempotencyKey = `consolidated-drafts/${currentPeriod}`;
      const [existingAudit] = await db
        .select({ id: emailAuditLog.id })
        .from(emailAuditLog)
        .where(
          and(
            eq(emailAuditLog.idempotencyKey, idempotencyKey),
            eq(emailAuditLog.status, 'success'),
          ),
        )
        .limit(1);

      if (existingAudit) {
        emailSkippedReason = `Summary email for ${currentPeriod} already sent.`;
      } else {
        const apiKey = resolveResendApiKey('Playhouse Media Group');
        const fromEmail = resolveDefaultFromEmail('Playhouse Media Group');
        const adminBaseUrl =
          process.env.NEXT_PUBLIC_ADMIN_URL || 'https://admin.playhousemedia.co.za';
        const subject = `[Consolidated Drafts] ${currentPeriod} — ${drafts.length} Month-End Draft Invoice${drafts.length === 1 ? '' : 's'} Ready for Review`;

        if (!apiKey) {
          emailSkippedReason = 'Resend API key is not configured.';
        } else {
          const emailClient = createEmailClient({
            apiKey,
            from: `PMG Hub Automation <${fromEmail}>`,
            adminEmail: PRIMARY_DIGEST_EMAIL,
          });

          const totalDraftAmount = drafts.reduce((sum, d) => sum + Number(d.total), 0);

          const textLines = [
            `Month-End Consolidated Draft Invoices (${currentPeriod})`,
            '',
            `Generated ${drafts.length} draft invoice${drafts.length === 1 ? '' : 's'} on ${fmtDate(todayStr)} totaling ${formatZAR(totalDraftAmount)}. Please review each draft (VAT, line items, notes) and issue when ready:`,
            '',
            ...drafts.map(
              (d) =>
                `- ${d.documentNumber} — ${d.clientName} (${d.divisionName} · ${d.projectCount} job${d.projectCount === 1 ? '' : 's'} · ${formatZAR(Number(d.total))}): ${adminBaseUrl}/billing/invoices/${d.invoiceId}`,
            ),
          ];
          const textBody = textLines.join('\n');

          const reactBody = React.createElement(
            'div',
            {
              style: {
                fontFamily: 'Inter, Arial, sans-serif',
                maxWidth: '640px',
                margin: '0 auto',
                color: '#0f172a',
                padding: '24px',
              },
            },
            React.createElement(
              'h2',
              { style: { margin: '0 0 8px 0', fontSize: '20px' } },
              `Month-End Consolidated Draft Invoices (${currentPeriod})`,
            ),
            React.createElement(
              'p',
              { style: { margin: '0 0 16px 0', color: '#475569', fontSize: '14px' } },
              `Generated ${drafts.length} draft invoice${drafts.length === 1 ? '' : 's'} on ${fmtDate(todayStr)} totaling ${formatZAR(totalDraftAmount)}. Please review each draft (VAT, line items, notes) and issue when ready:`,
            ),
            React.createElement(
              'ul',
              { style: { paddingLeft: '18px', margin: '0 0 20px 0' } },
              drafts.map((d) =>
                React.createElement(
                  'li',
                  { key: d.invoiceId, style: { marginBottom: '10px', fontSize: '14px' } },
                  React.createElement('strong', null, `${d.documentNumber} — ${d.clientName}`),
                  ` (${d.divisionName} · ${d.projectCount} job${d.projectCount === 1 ? '' : 's'} · ${formatZAR(Number(d.total))}) `,
                  React.createElement(
                    'a',
                    {
                      href: `${adminBaseUrl}/billing/invoices/${d.invoiceId}`,
                      style: { color: '#1d4ed8', fontWeight: 600 },
                    },
                    'Review & Issue →',
                  ),
                ),
              ),
            ),
          );

          const { data, error } = await emailClient({
            to: PRIMARY_DIGEST_EMAIL,
            subject,
            react: reactBody,
            text: textBody,
            idempotencyKey,
          });

          if (error) {
            errors.push(`Summary email failed: ${error.message}`);
          } else {
            emailSent = true;
          }

          if (adminUser?.id) {
            await db
              .insert(emailAuditLog)
              .values({
                resendEmailId: data?.id ?? null,
                emailType: 'custom',
                recipientEmail: PRIMARY_DIGEST_EMAIL,
                subject,
                sentBy: adminUser.id,
                status: error ? 'failed' : 'success',
                errorMessage: error?.message ?? null,
                idempotencyKey,
                customizationDetails: {
                  subType: 'consolidated_drafts',
                  period: currentPeriod,
                  generatedCount: drafts.length,
                  invoiceIds: drafts.map((d) => d.invoiceId),
                },
              })
              .onConflictDoNothing();
          }
        }
      }
    } catch (notifyErr: unknown) {
      const msg = notifyErr instanceof Error ? notifyErr.message : String(notifyErr);
      console.error('[CRON:CONSOLIDATED_DRAFTS] Summary notification/audit failed:', notifyErr);
      errors.push(`Summary notification/audit failed: ${msg}`);
    }
  }

  if (drafts.length > 0) {
    try {
      revalidatePath('/billing/invoices');
      revalidatePath('/projects');
      revalidatePath('/dashboard');
    } catch {
      // Ignore outside Next.js request context
    }
  }

  return {
    success: errors.length === 0,
    date: todayStr,
    period: currentPeriod,
    generatedCount: drafts.length,
    drafts,
    emailSent,
    emailSkippedReason,
    errors,
  };
}
