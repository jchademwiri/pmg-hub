import { NextResponse } from 'next/server';
import { getUpcomingExpirationsForReminders, getDb, clients, eq, addDays } from '@pmg/db';
import {
  createEmailClient,
  ComplianceReminderEmail,
  DEFAULT_REPLY_TO,
  resolveResendApiKey,
  resolveDefaultFromEmail,
} from '@pmg/emails';
import React from 'react';
import { getPortalBaseUrl } from '@/lib/portal-url';
import { authorizeCronRequest } from '@/lib/cron-auth';

export const dynamic = 'force-dynamic';
export const revalidate = 0;
export const maxDuration = 300;

export async function GET(req: Request) {
  const unauthorized = authorizeCronRequest(req);
  if (unauthorized) return unauthorized;

  try {
    const db = getDb();
    const allDocuments = await getUpcomingExpirationsForReminders();

    const today = new Date();
    const todayStr = today.toISOString().split('T')[0]!;
    const is25th = today.getDate() === 25;
    const is10th = today.getDate() === 10;

    const exactly14Days = addDays(todayStr, 14);
    const exactly7Days = addDays(todayStr, 7);
    const yesterday = addDays(todayStr, -1);

    const currentYearMonth = todayStr.substring(0, 7);

    const grouped = new Map<string, typeof allDocuments>();
    for (const doc of allDocuments) {
      if (!grouped.has(doc.clientId)) grouped.set(doc.clientId, []);
      grouped.get(doc.clientId)!.push(doc);
    }

    const portalUrl = `${getPortalBaseUrl()}/compliance`;
    let emailsSent = 0;

    for (const [clientId, docs] of grouped.entries()) {
      const expiringToNotify = [];

      for (const doc of docs) {
        let statusText = '';
        const docExpYearMonth = doc.expiryDate.substring(0, 7);

        if (doc.expiryDate === exactly14Days) {
          statusText = 'Expiring in 14 days';
        } else if (doc.expiryDate === exactly7Days) {
          statusText = 'Expiring in 7 days';
        } else if (doc.expiryDate === yesterday) {
          statusText = 'Expired Yesterday';
        } else if (is10th && docExpYearMonth === currentYearMonth) {
          statusText = 'Expiring This Month';
        } else if (is25th) {
          const nextMonth = new Date(today);
          nextMonth.setMonth(nextMonth.getMonth() + 1);
          const nextNextMonth = new Date(today);
          nextNextMonth.setMonth(nextNextMonth.getMonth() + 2);

          if (
            docExpYearMonth === nextMonth.toISOString().substring(0, 7) ||
            docExpYearMonth === nextNextMonth.toISOString().substring(0, 7)
          ) {
            statusText = `Expiring in ${docExpYearMonth}`;
          }
        }

        if (statusText) {
          expiringToNotify.push({
            documentType: doc.documentType,
            customName: doc.customName,
            expiryDate: doc.expiryDate,
            status: statusText,
          });
        }
      }

      if (expiringToNotify.length > 0) {
        const [client] = await db.select().from(clients).where(eq(clients.id, clientId)).limit(1);
        if (client && client.email && client.isActive) {
          const apiKey = resolveResendApiKey('Playhouse Media Group');
          const fromEmail = resolveDefaultFromEmail('Playhouse Media Group');
          if (!apiKey) {
            console.error('[Compliance Cron] Missing PMG Resend API key');
            continue;
          }

          const emailClient = createEmailClient({
            apiKey,
            from: `Playhouse Media Group <${fromEmail}>`,
            adminEmail: fromEmail,
          });

          await emailClient({
            to: client.email,
            subject: 'Action Required: Compliance Documents Expiring',
            react: React.createElement(ComplianceReminderEmail, {
              recipientName: client.name,
              documents: expiringToNotify,
              portalUrl,
            }),
            replyTo: DEFAULT_REPLY_TO,
            idempotencyKey: `compliance-reminder/${clientId}/${todayStr}`,
          });

          emailsSent++;
        }
      }
    }

    return NextResponse.json({ success: true, processedClients: grouped.size, emailsSent });
  } catch (error: unknown) {
    console.error('Compliance Cron Error:', error);
    return NextResponse.json(
      { success: false, error: 'Failed to process compliance reminders.' },
      { status: 500 },
    );
  }
}
