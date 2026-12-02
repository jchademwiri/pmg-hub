import * as React from 'react';
import { getScopedPortalDb } from '@/lib/portal-session';
import { invoices, billingLineItems, divisions, divisionBillingSettings, eq, and } from '@pmg/db';
import { notFound } from 'next/navigation';
import { BillingDocumentView } from '@/components/billing-document-view';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

interface PageProps {
  params: Promise<{ id: string }>;
}

export default async function InvoiceDetailPage({ params }: PageProps) {
  const { client, run } = await getScopedPortalDb();
  const { id } = await params;
  if (!UUID_RE.test(id)) {
    notFound();
  }

  const data = await run(async (db) => {
    const [invoice] = await db
      .select()
      .from(invoices)
      .where(and(eq(invoices.id, id), eq(invoices.clientId, client.id)))
      .limit(1);

    if (!invoice || invoice.status === 'draft') {
      return null;
    }

    const [[division], [divSettings], lineItems] = await Promise.all([
      db.select().from(divisions).where(eq(divisions.id, invoice.divisionId)).limit(1),
      db
        .select()
        .from(divisionBillingSettings)
        .where(eq(divisionBillingSettings.divisionId, invoice.divisionId))
        .limit(1),
      db
        .select()
        .from(billingLineItems)
        .where(
          and(
            eq(billingLineItems.documentType, 'invoice'),
            eq(billingLineItems.documentId, invoice.id),
          ),
        )
        .orderBy(billingLineItems.sortOrder),
    ]);

    return { invoice, division, divSettings, lineItems };
  });

  if (!data) {
    notFound();
  }

  const { invoice, division, divSettings, lineItems } = data;

  return (
    <BillingDocumentView
      type="invoice"
      document={{
        id: invoice.id,
        documentNumber: invoice.documentNumber,
        date: invoice.invoiceDate,
        dueDateOrExpiry: invoice.dueDate,
        status: invoice.status,
        subtotal: invoice.subtotal,
        discountAmount: invoice.discountAmount,
        vatAmount: invoice.vatAmount,
        total: invoice.total,
        notes: invoice.notes,
        terms: invoice.terms,
      }}
      client={client}
      division={division}
      divSettings={divSettings}
      lineItems={lineItems}
    />
  );
}
