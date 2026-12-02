import { NextResponse } from 'next/server';

import {
  generateAccountingPdf,
  isAccountingReportType,
} from '@pmg/accounting/server-accounting-pdf';
import { auth, requireRole, type Session } from '@/lib/auth';

export const dynamic = 'force-dynamic';
export const maxDuration = 300;

export async function GET(req: Request, { params }: { params: Promise<{ type: string }> }) {
  const session = await auth.api.getSession({ headers: req.headers });
  if (!session?.user) {
    return NextResponse.json({ error: 'Unauthorized.' }, { status: 401 });
  }
  if (!requireRole(session as Session, 'admin')) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
  }

  const { type } = await params;
  if (!isAccountingReportType(type)) {
    return NextResponse.json({ error: 'Unknown export type.' }, { status: 404 });
  }

  try {
    const url = new URL(req.url);
    const period = url.searchParams.get('period') ?? undefined;
    const accountId = url.searchParams.get('accountId') ?? undefined;
    const divisionId = url.searchParams.get('divisionId') ?? undefined;

    const result = await generateAccountingPdf(type, { period, accountId, divisionId });
    if (!result) {
      return NextResponse.json({ error: 'Report not available.' }, { status: 404 });
    }
    if ('error' in result) {
      return NextResponse.json({ error: result.error }, { status: 400 });
    }

    return new NextResponse(new Uint8Array(result.buffer), {
      headers: {
        'Content-Type': 'application/pdf',
        'Content-Disposition': `attachment; filename="${result.fileName}"`,
        'Cache-Control': 'no-store',
      },
    });
  } catch (error) {
    console.error(`[accounting/export/${type}] Error generating accounting PDF:`, error);
    return NextResponse.json(
      {
        error: 'Failed to generate accounting report export',
      },
      { status: 500 },
    );
  }
}
