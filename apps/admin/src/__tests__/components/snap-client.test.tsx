import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import React from 'react';

vi.mock('next/navigation', () => ({
  useRouter: () => ({
    refresh: vi.fn(),
  }),
}));

vi.mock('next/link', () => ({
  default: ({ href, children }: { href: string; children: React.ReactNode }) => (
    <a href={href}>{children}</a>
  ),
}));

vi.mock('sonner', () => ({
  toast: {
    error: vi.fn(),
    success: vi.fn(),
  },
}));

import { SnapClient } from '@/app/snap/snap-client';

const baseProps = {
  isUnlocked: true,
  isConfigured: true,
  isAdminLoggedIn: true,
  divisions: [{ id: 'div-1', name: 'TES' }],
  defaultDivisionId: 'div-1',
  categories: ['Stationery', 'Printing', 'Transport', 'Hosting'],
  todayStr: '2026-11-28',
};

describe('SnapClient OCR auto-fill', () => {
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    vi.clearAllMocks();
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  it('shows scanning indicator and pre-fills unedited fields when an image is selected', async () => {
    let resolveOcr!: (val: Response) => void;
    const fetchMock = vi.fn().mockReturnValue(
      new Promise<Response>((resolve) => {
        resolveOcr = resolve;
      }),
    );
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const { container } = render(<SnapClient {...baseProps} />);
    const fileInput = container.querySelector('input[type="file"]') as HTMLInputElement;
    const file = new File([new Uint8Array(64)], 'receipt.jpg', { type: 'image/jpeg' });

    fireEvent.change(fileInput, { target: { files: [file] } });

    expect(screen.getByText('Scanning receipt...')).toBeInTheDocument();
    expect(fetchMock).toHaveBeenCalledWith(
      '/api/quick-snap/ocr',
      expect.objectContaining({ method: 'POST' }),
    );

    resolveOcr({
      ok: true,
      json: async () => ({
        data: {
          amount: 145.75,
          date: '2026-11-25',
          vendor: 'PostNet',
          category: 'Printing',
          description: 'Document binding',
        },
      }),
    } as Response);

    await waitFor(() => {
      expect(screen.queryByText('Scanning receipt...')).not.toBeInTheDocument();
    });

    expect((screen.getByLabelText(/amount/i) as HTMLInputElement).value).toBe('145.75');
    expect((screen.getByLabelText(/date/i) as HTMLInputElement).value).toBe('2026-11-25');
    expect((screen.getByLabelText(/vendor \/ quick note/i) as HTMLInputElement).value).toBe(
      'PostNet — Document binding',
    );
  });

  it('preserves manually edited fields instead of overwriting them with OCR results', async () => {
    globalThis.fetch = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        data: {
          amount: 999.0,
          date: '2026-11-20',
          vendor: 'Makro',
          category: 'Stationery',
          description: 'Paper reams',
        },
      }),
    }) as unknown as typeof fetch;

    const { container } = render(<SnapClient {...baseProps} />);
    const amountInput = screen.getByLabelText(/amount/i) as HTMLInputElement;
    fireEvent.change(amountInput, { target: { value: '50.00' } });

    const fileInput = container.querySelector('input[type="file"]') as HTMLInputElement;
    const file = new File([new Uint8Array(64)], 'receipt.png', { type: 'image/png' });
    fireEvent.change(fileInput, { target: { files: [file] } });

    await waitFor(() => {
      expect((screen.getByLabelText(/vendor \/ quick note/i) as HTMLInputElement).value).toBe(
        'Makro — Paper reams',
      );
    });

    expect(amountInput.value).toBe('50.00');
    expect((screen.getByLabelText(/date/i) as HTMLInputElement).value).toBe('2026-11-20');
  });

  it('does not call OCR for non-image files such as PDFs', () => {
    const fetchMock = vi.fn();
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const { container } = render(<SnapClient {...baseProps} />);
    const fileInput = container.querySelector('input[type="file"]') as HTMLInputElement;
    const pdf = new File([new Uint8Array(64)], 'slip.pdf', { type: 'application/pdf' });

    fireEvent.change(fileInput, { target: { files: [pdf] } });

    expect(screen.queryByText('Scanning receipt...')).not.toBeInTheDocument();
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
