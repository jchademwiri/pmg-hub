'use server';

import { getScopedPortalDb } from '@/lib/portal-session';
import {
  quotations,
  divisionBillingSettings,
  organisationSettings,
  divisions,
  eq,
  and,
} from '@pmg/db';
import { revalidatePath } from 'next/cache';
import {
  createEmailClient,
  AdminQuoteAcceptedEmail,
  resolveResendApiKey,
  resolveDefaultFromEmail,
  resolveDivisionAdminEmail,
} from '@pmg/emails';
import React from 'react';
import { z } from 'zod';
import { getClientIp, checkRateLimit } from '@/lib/rate-limit';

const UUID_SCHEMA = z.string().uuid();

export async function acceptQuoteAction(quoteId: string): Promise<{ error?: string }> {
  const { client, session, run } = await getScopedPortalDb();

  try {
    if (!UUID_SCHEMA.safeParse(quoteId).success) {
      return { error: 'Invalid quote identifier.' };
    }

    // Rate limit quote responses (max 5 per minute per IP/Client)
    const ip = await getClientIp();
    const limitResult = await checkRateLimit(`quote-respond:${client.id}:${ip}`, 5, '60 s');
    if (!limitResult.success) {
      return { error: 'Too many requests. Please try again in a minute.' };
    }

    const txResult = await run(async (db) => {
      // Atomic conditional update: only transition if owned by client AND currently 'sent'
      const [updatedQuote] = await db
        .update(quotations)
        .set({
          status: 'accepted',
          acceptedAt: new Date(),
          clientActionBy: session.user.id,
          updatedAt: new Date(),
        })
        .where(
          and(
            eq(quotations.id, quoteId),
            eq(quotations.clientId, client.id),
            eq(quotations.status, 'sent'),
          ),
        )
        .returning();

      if (!updatedQuote) {
        const [existing] = await db
          .select({ id: quotations.id })
          .from(quotations)
          .where(and(eq(quotations.id, quoteId), eq(quotations.clientId, client.id)))
          .limit(1);
        return {
          error: existing ? 'This quote has already been responded to.' : 'Quote not found.',
        };
      }

      const [[divSettings], [orgSettings], [divRow]] = await Promise.all([
        updatedQuote.divisionId
          ? db
              .select()
              .from(divisionBillingSettings)
              .where(eq(divisionBillingSettings.divisionId, updatedQuote.divisionId))
              .limit(1)
          : Promise.resolve([null]),
        db.select().from(organisationSettings).limit(1),
        updatedQuote.divisionId
          ? db
              .select({ name: divisions.name })
              .from(divisions)
              .where(eq(divisions.id, updatedQuote.divisionId))
              .limit(1)
          : Promise.resolve([null]),
      ]);

      return { quote: updatedQuote, divSettings, orgSettings, divRow };
    });

    if ('error' in txResult && txResult.error) {
      return { error: txResult.error };
    }

    const { quote, divSettings, orgSettings, divRow } = txResult as {
      quote: typeof quotations.$inferSelect;
      divSettings: typeof divisionBillingSettings.$inferSelect | null;
      orgSettings: typeof organisationSettings.$inferSelect | null;
      divRow: { name: string } | null;
    };

    const recipient =
      divSettings?.salesRepEmail ||
      orgSettings?.email ||
      resolveDivisionAdminEmail(divRow?.name, divSettings?.salesRepEmail);
    const apiKey = resolveResendApiKey(divRow?.name);

    if (recipient && apiKey) {
      try {
        const fromEmail = resolveDefaultFromEmail(divRow?.name);
        const emailClient = createEmailClient({
          apiKey,
          from: `${divRow?.name || 'PMG'} Portal <${fromEmail}>`,
          adminEmail: fromEmail,
        });

        const adminUrl = process.env.ADMIN_URL || 'https://admin.playhousemedia.co.za';
        const viewUrl = `${adminUrl}/billing/quotes/${quoteId}`;
        const totalFormatted = `ZAR ${Number(quote.total).toLocaleString('en-ZA', { minimumFractionDigits: 2 })}`;

        await emailClient({
          to: recipient,
          subject: `Quote #${quote.documentNumber} has been ACCEPTED by ${client.businessName || client.name}`,
          react: React.createElement(AdminQuoteAcceptedEmail, {
            clientName: client.businessName || client.name,
            documentNumber: quote.documentNumber,
            totalAmount: totalFormatted,
            acceptedAt: new Date().toLocaleString('en-ZA'),
            viewUrl,
            companyName: divRow?.name || 'Playhouse Media Group',
            primaryColor: undefined,
            websiteUrl: divSettings?.divisionWebsite || undefined,
            logoUrl: divSettings?.logoUrl || undefined,
          }),
        });
      } catch (emailErr) {
        console.error('Failed to send quote acceptance email:', emailErr);
      }
    }

    revalidatePath(`/quotes/${quoteId}`);
    revalidatePath('/quotes');
    revalidatePath('/dashboard');
    return {};
  } catch (e) {
    console.error('acceptQuoteAction failed:', e);
    return { error: 'Failed to accept quote. Please try again.' };
  }
}

export async function declineQuoteAction(
  quoteId: string,
  reason: string,
): Promise<{ error?: string }> {
  const { client, session, run } = await getScopedPortalDb();

  try {
    if (!UUID_SCHEMA.safeParse(quoteId).success) {
      return { error: 'Invalid quote identifier.' };
    }

    // Rate limit quote responses (max 5 per minute per IP/Client)
    const ip = await getClientIp();
    const limitResult = await checkRateLimit(`quote-respond:${client.id}:${ip}`, 5, '60 s');
    if (!limitResult.success) {
      return { error: 'Too many requests. Please try again in a minute.' };
    }

    const txResult = await run(async (db) => {
      const [updatedQuote] = await db
        .update(quotations)
        .set({
          status: 'declined',
          declinedAt: new Date(),
          declineReason: reason || null,
          clientActionBy: session.user.id,
          updatedAt: new Date(),
        })
        .where(
          and(
            eq(quotations.id, quoteId),
            eq(quotations.clientId, client.id),
            eq(quotations.status, 'sent'),
          ),
        )
        .returning();

      if (!updatedQuote) {
        const [existing] = await db
          .select({ id: quotations.id })
          .from(quotations)
          .where(and(eq(quotations.id, quoteId), eq(quotations.clientId, client.id)))
          .limit(1);
        return {
          error: existing ? 'This quote has already been responded to.' : 'Quote not found.',
        };
      }

      const [[divSettings], [orgSettings], [divRow]] = await Promise.all([
        updatedQuote.divisionId
          ? db
              .select()
              .from(divisionBillingSettings)
              .where(eq(divisionBillingSettings.divisionId, updatedQuote.divisionId))
              .limit(1)
          : Promise.resolve([null]),
        db.select().from(organisationSettings).limit(1),
        updatedQuote.divisionId
          ? db
              .select({ name: divisions.name })
              .from(divisions)
              .where(eq(divisions.id, updatedQuote.divisionId))
              .limit(1)
          : Promise.resolve([null]),
      ]);

      return { quote: updatedQuote, divSettings, orgSettings, divRow };
    });

    if ('error' in txResult && txResult.error) {
      return { error: txResult.error };
    }

    const { quote, divSettings, orgSettings, divRow } = txResult as {
      quote: typeof quotations.$inferSelect;
      divSettings: typeof divisionBillingSettings.$inferSelect | null;
      orgSettings: typeof organisationSettings.$inferSelect | null;
      divRow: { name: string } | null;
    };

    const recipient =
      divSettings?.salesRepEmail ||
      orgSettings?.email ||
      resolveDivisionAdminEmail(divRow?.name, divSettings?.salesRepEmail);
    const apiKey = resolveResendApiKey(divRow?.name);

    if (recipient && apiKey) {
      try {
        const fromEmail = resolveDefaultFromEmail(divRow?.name);
        const emailClient = createEmailClient({
          apiKey,
          from: `${divRow?.name || 'PMG'} Portal <${fromEmail}>`,
          adminEmail: fromEmail,
        });

        await emailClient({
          to: recipient,
          subject: `Quote #${quote.documentNumber} has been DECLINED by ${client.businessName || client.name}`,
          react: React.createElement(
            'div',
            { style: { fontFamily: 'sans-serif', padding: '20px' } },
            React.createElement('p', {}, 'Hi there,'),
            React.createElement(
              'p',
              {},
              `Client `,
              React.createElement('strong', {}, client.businessName || client.name),
              ` has declined Quote #${quote.documentNumber} on ${new Date().toLocaleString()}.`,
            ),
            React.createElement(
              'p',
              {},
              `Reason given: `,
              React.createElement('em', {}, reason || 'None provided'),
              '.',
            ),
            React.createElement(
              'p',
              {},
              `You can view this quote in ${process.env.ADMIN_URL || 'https://admin.playhousemedia.co.za'}.`,
            ),
            React.createElement('p', {}, 'Best regards,'),
            React.createElement('p', {}, `${divRow?.name || 'PMG'} Portal`),
          ),
        });
      } catch (emailErr) {
        console.error('Failed to send quote decline email:', emailErr);
      }
    }

    revalidatePath(`/quotes/${quoteId}`);
    revalidatePath('/quotes');
    revalidatePath('/dashboard');
    return {};
  } catch (e) {
    console.error('declineQuoteAction failed:', e);
    return { error: 'Failed to decline quote. Please try again.' };
  }
}
