import { NextResponse } from 'next/server';
import { cookies, headers } from 'next/headers';
import { db, expenseDrafts } from '@pmg/db';
import { auth } from '@/lib/auth';
import { getSASTToday } from '@/lib/format';
import { uploadReceiptToR2 } from '@/lib/r2';
import { QUICK_SNAP_COOKIE_NAME, verifyQuickSnapToken } from '@/lib/quick-snap-auth';

async function isAuthorizedForQuickSnap(): Promise<boolean> {
  const cookieStore = await cookies();
  const snapToken = cookieStore.get(QUICK_SNAP_COOKIE_NAME)?.value;
  if (verifyQuickSnapToken(snapToken)) {
    return true;
  }

  // Also allow logged-in admin users directly
  try {
    const reqHeaders = await headers();
    const session = await auth.api.getSession({ headers: reqHeaders });
    if (session?.user && (session.user as { isActive?: boolean }).isActive !== false) {
      return true;
    }
  } catch {
    // Ignore session lookup errors
  }

  return false;
}

export async function POST(request: Request) {
  if (!(await isAuthorizedForQuickSnap())) {
    return NextResponse.json(
      { error: 'Device is locked. Enter your 6-digit PIN to continue.' },
      { status: 401 },
    );
  }

  try {
    const formData = await request.formData();

    const rawDate = String(formData.get('date') || '').trim() || getSASTToday();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(rawDate)) {
      return NextResponse.json({ error: 'Invalid date format (YYYY-MM-DD).' }, { status: 400 });
    }
    const today = getSASTToday();
    if (rawDate > today) {
      return NextResponse.json({ error: 'Receipt date cannot be in the future.' }, { status: 400 });
    }

    const rawAmount = String(formData.get('amount') || '').trim();
    let parsedAmount: string | null = null;
    if (rawAmount !== '') {
      const numeric = Number(rawAmount);
      if (!Number.isFinite(numeric) || numeric <= 0) {
        return NextResponse.json(
          { error: 'Amount must be greater than R0 (or leave blank to fill in on approval).' },
          { status: 400 },
        );
      }
      parsedAmount = numeric.toFixed(2);
    }

    const receiptEntry = formData.get('receipt');
    const receiptFile = receiptEntry instanceof File && receiptEntry.size > 0 ? receiptEntry : null;

    if (!receiptFile && !parsedAmount) {
      return NextResponse.json(
        { error: 'Snap a receipt photo/PDF or enter an amount to save a draft.' },
        { status: 400 },
      );
    }

    const rawDivisionId = String(formData.get('divisionId') || '').trim();
    const uuidRegex = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
    const divisionId = rawDivisionId && uuidRegex.test(rawDivisionId) ? rawDivisionId : null;

    const category = String(formData.get('category') || '').trim() || null;
    const description = String(formData.get('description') || '').trim() || null;

    const receiptData = await uploadReceiptToR2(receiptFile);
    if (receiptData.error) {
      return NextResponse.json({ error: receiptData.error }, { status: 400 });
    }

    const [inserted] = await db
      .insert(expenseDrafts)
      .values({
        status: 'pending',
        date: rawDate,
        divisionId,
        category,
        description,
        amount: parsedAmount,
        receiptUrl: receiptData.url ?? null,
        receiptFileName: receiptData.fileName ?? null,
        receiptFileSize: receiptData.fileSize ? String(receiptData.fileSize) : null,
      })
      .returning({ id: expenseDrafts.id });

    return NextResponse.json({ ok: true, id: inserted?.id });
  } catch (err) {
    console.error('Failed to submit Quick Receipt Snap draft:', err);
    return NextResponse.json(
      { error: 'Failed to save receipt draft. Please try again.' },
      { status: 500 },
    );
  }
}
