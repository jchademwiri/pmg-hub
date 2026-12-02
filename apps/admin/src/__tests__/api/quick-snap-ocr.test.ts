import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const mockCookiesGet = vi.fn();
const mockHeaders = vi.fn();

vi.mock('next/headers', () => ({
  cookies: vi.fn(async () => ({
    get: mockCookiesGet,
  })),
  headers: () => mockHeaders(),
}));

import { auth, requireRole } from '@/lib/auth';
import { QUICK_SNAP_COOKIE_NAME, createQuickSnapToken } from '@/lib/quick-snap-auth';
import { POST } from '@/app/api/quick-snap/ocr/route';

function makeImageFile(name = 'receipt.jpg', type = 'image/jpeg', sizeBytes = 1024): File {
  const bytes = new Uint8Array(sizeBytes);
  return new File([bytes], name, { type });
}

function makeFormRequest(fd: FormData): Request {
  return {
    formData: async () => fd,
  } as unknown as Request;
}

describe('POST /api/quick-snap/ocr', () => {
  const originalApiKey = process.env.GOOGLE_GENERATIVE_AI_API_KEY;
  const originalPin = process.env.QUICK_SNAP_PIN;
  const originalSecret = process.env.QUICK_SNAP_SECRET;
  const originalAuthSecret = process.env.BETTER_AUTH_SECRET;
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    vi.clearAllMocks();
    mockCookiesGet.mockReset();
    mockCookiesGet.mockReturnValue(undefined);
    mockHeaders.mockReset();
    mockHeaders.mockResolvedValue(new Headers());
    vi.mocked(auth.api.getSession).mockReset();
    vi.mocked(auth.api.getSession).mockResolvedValue({
      user: {
        id: 'admin-1',
        role: 'admin',
        isActive: true,
        name: 'Admin',
        email: 'admin@pmg.co.za',
      },
      session: { id: 'sess-1', userId: 'admin-1' },
    } as never);
    vi.mocked(requireRole).mockReset();
    vi.mocked(requireRole).mockReturnValue(true);
    delete process.env.GOOGLE_GENERATIVE_AI_API_KEY;
    delete process.env.QUICK_SNAP_PIN;
    delete process.env.QUICK_SNAP_SECRET;
    process.env.BETTER_AUTH_SECRET = 'unit-test-only'; // gitleaks:allow
  });

  afterEach(() => {
    if (originalApiKey === undefined) {
      delete process.env.GOOGLE_GENERATIVE_AI_API_KEY;
    } else {
      process.env.GOOGLE_GENERATIVE_AI_API_KEY = originalApiKey;
    }
    if (originalPin === undefined) {
      delete process.env.QUICK_SNAP_PIN;
    } else {
      process.env.QUICK_SNAP_PIN = originalPin;
    }
    if (originalSecret === undefined) {
      delete process.env.QUICK_SNAP_SECRET;
    } else {
      process.env.QUICK_SNAP_SECRET = originalSecret;
    }
    if (originalAuthSecret === undefined) {
      delete process.env.BETTER_AUTH_SECRET;
    } else {
      process.env.BETTER_AUTH_SECRET = originalAuthSecret;
    }
    globalThis.fetch = originalFetch;
  });

  it('rejects requests with neither a valid PIN cookie nor an active admin session', async () => {
    vi.mocked(auth.api.getSession).mockResolvedValueOnce(null);

    const fd = new FormData();
    fd.set('receipt', makeImageFile());
    const res = await POST(makeFormRequest(fd));

    expect(res.status).toBe(401);
    const json = (await res.json()) as { error?: string };
    expect(json.error).toMatch(/locked/i);
  });

  it('rejects non-admin logged-in users when no PIN cookie is present', async () => {
    vi.mocked(requireRole).mockReturnValueOnce(false);

    const fd = new FormData();
    fd.set('receipt', makeImageFile());
    const res = await POST(makeFormRequest(fd));

    expect(res.status).toBe(401);
  });

  it('authorizes requests with a valid quick-snap PIN cookie even without a Better Auth session', async () => {
    vi.mocked(auth.api.getSession).mockResolvedValueOnce(null);
    process.env.QUICK_SNAP_PIN = '482910';
    const token = createQuickSnapToken();
    mockCookiesGet.mockImplementation((name: string) =>
      name === QUICK_SNAP_COOKIE_NAME && token ? { value: token } : undefined,
    );

    const fd = new FormData();
    fd.set('receipt', makeImageFile());
    const res = await POST(makeFormRequest(fd));

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ skipped: true });
  });

  it('validates file presence, MIME type, and 10MB max size', async () => {
    const emptyRes = await POST(makeFormRequest(new FormData()));
    expect(emptyRes.status).toBe(400);
    expect(((await emptyRes.json()) as { error: string }).error).toMatch(/required/i);

    const badMimeFd = new FormData();
    badMimeFd.set('receipt', makeImageFile('slip.pdf', 'application/pdf', 512));
    const badMimeRes = await POST(makeFormRequest(badMimeFd));
    expect(badMimeRes.status).toBe(400);
    expect(((await badMimeRes.json()) as { error: string }).error).toMatch(/JPEG, PNG, and WebP/i);

    const oversizedFd = new FormData();
    oversizedFd.set('receipt', makeImageFile('huge.png', 'image/png', 10 * 1024 * 1024 + 1));
    const oversizedRes = await POST(makeFormRequest(oversizedFd));
    expect(oversizedRes.status).toBe(400);
    expect(((await oversizedRes.json()) as { error: string }).error).toMatch(/10MB/i);
  });

  it('gracefully returns { skipped: true } (HTTP 200) when GOOGLE_GENERATIVE_AI_API_KEY is unset', async () => {
    const fetchSpy = vi.fn();
    globalThis.fetch = fetchSpy as unknown as typeof fetch;

    const fd = new FormData();
    fd.set('receipt', makeImageFile('receipt.webp', 'image/webp', 256));

    const res = await POST(makeFormRequest(fd));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ skipped: true });
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('extracts and normalizes valid receipt JSON from Gemini vision', async () => {
    process.env.GOOGLE_GENERATIVE_AI_API_KEY = 'test-gemini-key';
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        candidates: [
          {
            content: {
              parts: [
                {
                  text: JSON.stringify({
                    amount: 249.5,
                    date: '2026-11-20',
                    vendor: 'PostNet',
                    category: 'printing & binding',
                    description: 'Tender pack printing',
                  }),
                },
              ],
            },
          },
        ],
      }),
    });
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const fd = new FormData();
    fd.set('receipt', makeImageFile('slip.jpg', 'image/jpeg', 512));
    fd.set('categories', JSON.stringify(['Stationery', 'Printing & Binding', 'Transport']));

    const res = await POST(makeFormRequest(fd));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      data: {
        amount: 249.5,
        date: '2026-11-20',
        vendor: 'PostNet',
        category: 'Printing & Binding',
        description: 'Tender pack printing',
      },
    });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect((init.headers as Record<string, string>)['x-goog-api-key']).toBe('test-gemini-key');
  });

  it('handles malformed Gemini output cleanly without throwing', async () => {
    process.env.GOOGLE_GENERATIVE_AI_API_KEY = 'test-gemini-key';
    globalThis.fetch = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        candidates: [{ content: { parts: [{ text: 'not valid json' }] } }],
      }),
    }) as unknown as typeof fetch;

    const fd = new FormData();
    fd.set('receipt', makeImageFile('slip.png', 'image/png', 256));

    const res = await POST(makeFormRequest(fd));
    expect(res.status).toBe(422);
    const json = (await res.json()) as { error?: string; data?: unknown };
    expect(json.error).toBeDefined();
    expect(json.data).toBeUndefined();
  });

  it('rejects impossible calendar dates like 2026-02-30 while preserving valid leap days', async () => {
    process.env.GOOGLE_GENERATIVE_AI_API_KEY = 'test-gemini-key';
    globalThis.fetch = vi
      .fn()
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          candidates: [
            {
              content: {
                parts: [{ text: JSON.stringify({ amount: 50, date: '2026-02-30' }) }],
              },
            },
          ],
        }),
      })
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          candidates: [
            {
              content: {
                parts: [{ text: JSON.stringify({ amount: 50, date: '2028-02-29' }) }],
              },
            },
          ],
        }),
      }) as unknown as typeof fetch;

    const fd1 = new FormData();
    fd1.set('receipt', makeImageFile('slip1.jpg', 'image/jpeg', 256));
    const res1 = await POST(makeFormRequest(fd1));
    expect(res1.status).toBe(200);
    expect((await res1.json()).data.date).toBeNull();

    const fd2 = new FormData();
    fd2.set('receipt', makeImageFile('slip2.jpg', 'image/jpeg', 256));
    const res2 = await POST(makeFormRequest(fd2));
    expect(res2.status).toBe(200);
    expect((await res2.json()).data.date).toBe('2028-02-29');
  });
});
