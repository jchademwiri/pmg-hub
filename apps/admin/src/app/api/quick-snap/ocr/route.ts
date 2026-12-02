import { NextResponse } from 'next/server';
import { cookies, headers } from 'next/headers';
import { z } from 'zod';
import { auth, requireRole } from '@/lib/auth';
import { QUICK_SNAP_COOKIE_NAME, verifyQuickSnapToken } from '@/lib/quick-snap-auth';

const ALLOWED_OCR_MIME_TYPES = ['image/jpeg', 'image/png', 'image/webp'] as const;
const MAX_OCR_FILE_SIZE = 10 * 1024 * 1024; // 10MB
const GEMINI_VISION_MODELS = ['gemini-2.5-flash', 'gemini-flash-latest'] as const;

function isValidIsoCalendarDate(value: string): boolean {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!match) return false;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const utc = new Date(Date.UTC(year, month - 1, day));
  return (
    utc.getUTCFullYear() === year && utc.getUTCMonth() === month - 1 && utc.getUTCDate() === day
  );
}

const ReceiptOcrSchema = z.object({
  amount: z
    .union([z.number(), z.string(), z.null()])
    .optional()
    .transform((val) => {
      if (val === null || val === undefined || val === '') return null;
      const num = typeof val === 'number' ? val : Number(String(val).replace(/[^0-9.-]/g, ''));
      return Number.isFinite(num) && num > 0 ? Math.round(num * 100) / 100 : null;
    }),
  date: z
    .string()
    .nullable()
    .optional()
    .transform((val) => {
      if (!val) return null;
      const trimmed = val.trim();
      return isValidIsoCalendarDate(trimmed) ? trimmed : null;
    }),
  vendor: z
    .string()
    .nullable()
    .optional()
    .transform((val) => val?.trim() || null),
  category: z
    .string()
    .nullable()
    .optional()
    .transform((val) => val?.trim() || null),
  description: z
    .string()
    .nullable()
    .optional()
    .transform((val) => val?.trim() || null),
});

export type ExtractedReceiptDetails = z.infer<typeof ReceiptOcrSchema>;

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
    if (
      session?.user &&
      (session.user as { isActive?: boolean }).isActive !== false &&
      requireRole(session, 'admin')
    ) {
      return true;
    }
  } catch {
    // Ignore session lookup errors
  }

  return false;
}

function parseCategoriesInput(raw: FormDataEntryValue | null): string[] {
  if (typeof raw !== 'string' || !raw.trim()) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    if (Array.isArray(parsed)) {
      return parsed.filter(
        (item): item is string => typeof item === 'string' && item.trim().length > 0,
      );
    }
  } catch {
    return raw
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
  }
  return [];
}

function extractJsonText(raw: string): string {
  const fenced = raw.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fenced?.[1]) return fenced[1].trim();
  const start = raw.indexOf('{');
  const end = raw.lastIndexOf('}');
  if (start !== -1 && end > start) {
    return raw.slice(start, end + 1);
  }
  return raw.trim();
}

function matchCategory(extracted: string | null, categories: string[]): string | null {
  if (!extracted) return null;
  if (categories.length === 0) return extracted;
  const exact = categories.find((c) => c.toLowerCase() === extracted.toLowerCase());
  if (exact) return exact;
  const partial = categories.find(
    (c) =>
      c.toLowerCase().includes(extracted.toLowerCase()) ||
      extracted.toLowerCase().includes(c.toLowerCase()),
  );
  return partial ?? null;
}

async function callGeminiVision(
  apiKey: string,
  mimeType: string,
  base64Image: string,
  categories: string[],
): Promise<string | null> {
  const categoryClause =
    categories.length > 0
      ? `Pick "category" strictly from this list (or null if none fits): ${JSON.stringify(categories)}.`
      : 'Set "category" to a concise category name or null if unclear.';

  const prompt = [
    'Extract expense receipt details from this image and respond ONLY with a strict JSON object matching:',
    '{ "amount": number | null, "date": string | null, "vendor": string | null, "category": string | null, "description": string | null }',
    '- "amount": total paid as a positive number (no currency symbol), or null.',
    '- "date": transaction date formatted strictly as YYYY-MM-DD, or null.',
    '- "vendor": merchant/store name, or null.',
    `- ${categoryClause}`,
    '- "description": short summary of purchased items or service (max 80 chars), or null.',
  ].join('\n');

  for (const model of GEMINI_VISION_MODELS) {
    try {
      const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`;
      const res = await fetch(url, {
        method: 'POST',
        signal: AbortSignal.timeout(25_000),
        headers: {
          'Content-Type': 'application/json',
          'x-goog-api-key': apiKey,
        },
        body: JSON.stringify({
          contents: [
            {
              parts: [
                { text: prompt },
                {
                  inline_data: {
                    mime_type: mimeType,
                    data: base64Image,
                  },
                },
              ],
            },
          ],
          generationConfig: {
            temperature: 0.1,
            maxOutputTokens: 500,
            responseMimeType: 'application/json',
          },
        }),
      });

      if (res.ok) {
        const data = await res.json();
        const text = data?.candidates?.[0]?.content?.parts?.[0]?.text;
        if (typeof text === 'string' && text.trim()) {
          return text;
        }
      } else {
        console.warn(`Gemini vision model ${model} returned status ${res.status}`);
      }
    } catch (err) {
      console.warn(`Gemini vision call failed on model ${model}:`, err);
    }
  }

  return null;
}

/**
 * Extracts structured expense details from a receipt image using Gemini Vision.
 * Gracefully skips ({ skipped: true }, HTTP 200) when GOOGLE_GENERATIVE_AI_API_KEY
 * is not configured so manual receipt capture is never blocked.
 */
export async function POST(request: Request) {
  if (!(await isAuthorizedForQuickSnap())) {
    return NextResponse.json(
      { error: 'Device is locked. Enter your 6-digit PIN to continue.' },
      { status: 401 },
    );
  }

  try {
    const formData = await request.formData();

    const rawFile = formData.get('receipt') ?? formData.get('file');
    if (
      !rawFile ||
      typeof rawFile === 'string' ||
      typeof (rawFile as File).arrayBuffer !== 'function' ||
      (rawFile as File).size === 0
    ) {
      return NextResponse.json({ error: 'Receipt image file is required.' }, { status: 400 });
    }

    const file = rawFile as File;
    const mimeType = (file.type || '').toLowerCase();
    if (!ALLOWED_OCR_MIME_TYPES.includes(mimeType as (typeof ALLOWED_OCR_MIME_TYPES)[number])) {
      return NextResponse.json(
        { error: 'Only JPEG, PNG, and WebP images are supported for receipt scanning.' },
        { status: 400 },
      );
    }

    if (file.size > MAX_OCR_FILE_SIZE) {
      return NextResponse.json(
        { error: 'Receipt image exceeds the 10MB size limit.' },
        { status: 400 },
      );
    }

    const apiKey = process.env.GOOGLE_GENERATIVE_AI_API_KEY?.trim();
    if (!apiKey) {
      return NextResponse.json({ skipped: true });
    }

    const categories = parseCategoriesInput(formData.get('categories'));
    const buffer = Buffer.from(await file.arrayBuffer());
    const base64Image = buffer.toString('base64');

    const rawText = await callGeminiVision(apiKey, mimeType, base64Image, categories);
    if (!rawText) {
      return NextResponse.json(
        { error: 'Could not extract receipt details. Please fill in manually.' },
        { status: 422 },
      );
    }

    let parsedJson: unknown;
    try {
      parsedJson = JSON.parse(extractJsonText(rawText));
    } catch {
      return NextResponse.json(
        { error: 'Invalid receipt scan format. Please fill in manually.' },
        { status: 422 },
      );
    }

    const parsed = ReceiptOcrSchema.safeParse(parsedJson);
    if (!parsed.success) {
      return NextResponse.json(
        { error: 'Invalid receipt scan format. Please fill in manually.' },
        { status: 422 },
      );
    }

    return NextResponse.json({
      data: {
        ...parsed.data,
        category: matchCategory(parsed.data.category, categories),
      },
    });
  } catch (err) {
    console.warn('Receipt OCR extraction failed:', err);
    return NextResponse.json(
      { error: 'Could not extract receipt details. Please fill in manually.' },
      { status: 500 },
    );
  }
}
