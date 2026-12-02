import { NextResponse } from 'next/server';
import { headers } from 'next/headers';

import { auth, requireRole, type Session } from '@/lib/auth';
import { generateBillingPdf } from '@/lib/server-billing-pdf';

type PdfType = 'invoice' | 'quote' | 'statement' | 'receipt' | 'credit-note' | 'credit_note';

const TYPES = new Set<PdfType>([
  'invoice',
  'quote',
  'statement',
  'receipt',
  'credit-note',
  'credit_note',
]);
const PERIODS = new Set(['current', 'previous', 'past3', 'past6']);

export const dynamic = 'force-dynamic';
export const maxDuration = 300;

export async function GET(
  req: Request,
  { params }: { params: Promise<{ type: string; id: string }> },
) {
  const session = await auth.api.getSession({ headers: await headers() });
  if (!session) {
    return NextResponse.json({ error: 'Unauthorized.' }, { status: 401 });
  }
  if (!requireRole(session as Session, 'admin')) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
  }

  const { type, id } = await params;
  if (!TYPES.has(type as PdfType)) {
    return NextResponse.json({ error: 'Unsupported PDF type.' }, { status: 400 });
  }

  try {
    const url = new URL(req.url);
    const year = url.searchParams.get('year');
    const monthPeriod = url.searchParams.get('monthPeriod');
    const statementType = url.searchParams.get('statementType');
    const includeDraftInvoiceId = url.searchParams.get('includeDraftInvoiceId') ?? undefined;
    const yearNum = year == null ? undefined : Number(year);
    if (
      year != null &&
      (year.trim() === '' || !Number.isFinite(yearNum) || !Number.isInteger(yearNum))
    ) {
      return NextResponse.json({ error: 'Invalid year parameter.' }, { status: 400 });
    }

    const filters = {
      ...(yearNum != null ? { year: yearNum } : {}),
      ...(monthPeriod && PERIODS.has(monthPeriod)
        ? { monthPeriod: monthPeriod as 'current' | 'previous' | 'past3' | 'past6' }
        : {}),
      ...(statementType === 'outstanding' || statementType === 'activity'
        ? { statementType: statementType as 'outstanding' | 'activity' }
        : {}),
      ...(includeDraftInvoiceId ? { includeDraftInvoiceId } : {}),
    };

    const result = await generateBillingPdf(type as PdfType, id, filters);
    if (!result) {
      return NextResponse.json({ error: 'Document not found.' }, { status: 404 });
    }

    return new NextResponse(new Uint8Array(result.buffer), {
      headers: {
        'Content-Type': 'application/pdf',
        'Content-Disposition': `attachment; filename="${result.fileName}"`,
        'Cache-Control': 'no-store',
      },
    });
  } catch (error) {
    console.error(`[billing/pdf/${type}/${id}] Error generating billing PDF:`, error);
    return NextResponse.json(
      {
        error: 'Failed to generate billing PDF',
      },
      { status: 500 },
    );
  }
}
