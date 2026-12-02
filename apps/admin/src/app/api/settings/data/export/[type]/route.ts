import { NextResponse } from 'next/server';

import { buildExport, type ExportType } from '@/lib/data-export';
import { auth, requireRole, type Session } from '@/lib/auth';

const exportTypes = new Set<ExportType>(['income-expenses', 'invoices', 'clients', 'full-json']);

export const dynamic = 'force-dynamic';
export const maxDuration = 300;

export async function GET(request: Request, context: { params: Promise<{ type: string }> }) {
  const session = await auth.api.getSession({ headers: request.headers });
  if (!session?.user) {
    return NextResponse.json({ error: 'Unauthorized.' }, { status: 401 });
  }

  const { type } = await context.params;
  if (!exportTypes.has(type as ExportType)) {
    return NextResponse.json({ error: 'Unknown export type' }, { status: 404 });
  }

  const requiredRole = type === 'full-json' ? 'super_admin' : 'admin';
  if (!requireRole(session as Session, requiredRole)) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
  }

  try {
    const exportFile = await buildExport(type as ExportType);

    return new NextResponse(exportFile.body, {
      headers: {
        'Content-Type': exportFile.contentType,
        'Content-Disposition': `attachment; filename="${exportFile.filename}"`,
        'Cache-Control': 'no-store',
      },
    });
  } catch (error) {
    console.error(`[settings/data/export/${type}] Error generating export:`, error);
    return NextResponse.json({ error: 'Failed to generate export.' }, { status: 500 });
  }
}
