/* eslint-disable @typescript-eslint/no-explicit-any */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import React from 'react';

const {
  mockGetBankBookBalanceForDate,
  mockSaveBankReconciliationDraft,
  mockFinalizeBankReconciliation,
} = vi.hoisted(() => ({
  mockGetBankBookBalanceForDate: vi.fn(),
  mockSaveBankReconciliationDraft: vi.fn(),
  mockFinalizeBankReconciliation: vi.fn(),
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

vi.mock('@/actions/finance/banking', () => ({
  getBankBookBalanceForDate: (...args: any[]) => mockGetBankBookBalanceForDate(...args),
  saveBankReconciliationDraft: (...args: any[]) => mockSaveBankReconciliationDraft(...args),
  finalizeBankReconciliation: (...args: any[]) => mockFinalizeBankReconciliation(...args),
}));

// Lightweight Select mock so we can inspect/change values cleanly in jsdom
vi.mock('@/components/ui/select', () => ({
  Select: ({ value, onValueChange, disabled, children }: any) => (
    <div data-testid="mock-select" data-value={value}>
      <select
        value={value}
        disabled={disabled}
        onChange={(e) => onValueChange?.(e.target.value)}
        aria-label="mock-select"
      >
        {children}
      </select>
    </div>
  ),
  SelectTrigger: ({ children }: any) => <>{children}</>,
  SelectValue: () => null,
  SelectContent: ({ children }: any) => <>{children}</>,
  SelectGroup: ({ children }: any) => <>{children}</>,
  SelectLabel: ({ children }: any) => <optgroup label={String(children)} />,
  SelectItem: ({ value, children }: any) => <option value={value}>{children}</option>,
}));

import { BankReconciliationDialog } from '@/components/finance/bank-reconciliation-dialog';

const allocationAccounts = [
  { id: 'a1250', code: '1250', name: "Director's Loan Account", type: 'asset' },
  { id: 'a3010', code: '3010', name: "Owner's Capital", type: 'equity' },
  { id: 'a5110', code: '5110', name: 'Bank Charges', type: 'expense' },
  { id: 'a4030', code: '4030', name: 'Interest Income', type: 'revenue' },
];

describe('BankReconciliationDialog', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockGetBankBookBalanceForDate.mockImplementation(async (accountCode: string) => {
      if (accountCode === '1020') return { bookBalance: 1400 };
      return { bookBalance: 46006 };
    });
    mockSaveBankReconciliationDraft.mockResolvedValue({
      status: 'variance',
      bookBalance: 46006,
      variance: -21006,
    });
    mockFinalizeBankReconciliation.mockResolvedValue({ status: 'reconciled', entryCount: 2 });
  });

  it('notifies user on variance, defaults shortfall allocation to 1250 (not 5110), and allows Save Draft', async () => {
    const onCompleted = vi.fn();
    const onOpenChange = vi.fn();

    render(
      <BankReconciliationDialog
        open={true}
        onOpenChange={onOpenChange}
        initialRecord={null}
        overviewBalances={{ '1010': 45000, '1020': 200, '1030': 0 }}
        allocationAccounts={allocationAccounts}
        today="2026-12-02"
        onCompleted={onCompleted}
      />,
    );

    await waitFor(() => {
      expect(screen.queryByText(/Loading…/i)).not.toBeInTheDocument();
    });

    const balInput = screen.getByLabelText(/statement balance/i) as HTMLInputElement;
    fireEvent.change(balInput, { target: { value: '25000' } });

    expect(screen.getByText(/Amounts do not balance/i)).toBeInTheDocument();

    const finalizeBtn = screen.getByRole('button', {
      name: /finalize & post reconciliation/i,
    }) as HTMLButtonElement;
    expect(finalizeBtn).toBeDisabled();

    // Add first line -> should default to 1250 and pre-fill 21006
    fireEvent.click(screen.getByRole('button', { name: /add allocation line/i }));
    const selects = screen.getAllByRole('combobox') as HTMLSelectElement[];
    // First select is recAccount, second is Target Account for Allocation #1
    expect(selects[1]?.value).toBe('1250');

    // Adjust line #1 to 20500 so R 506 remains unallocated, then Save Draft
    const amtInput1 = screen.getByLabelText(/amount \(r\)/i) as HTMLInputElement;
    fireEvent.change(amtInput1, { target: { value: '20500' } });
    fireEvent.change(screen.getByLabelText(/description/i), {
      target: { value: 'Owner drawings' },
    });

    expect(finalizeBtn).toBeDisabled();

    fireEvent.click(screen.getByRole('button', { name: /save progress & resume later/i }));
    await waitFor(() => {
      expect(mockSaveBankReconciliationDraft).toHaveBeenCalledWith(
        expect.objectContaining({
          accountCode: '1010',
          statementBalance: 25000,
          allocations: [
            expect.objectContaining({
              accountCode: '1250',
              amount: 20500,
              direction: 'outflow',
              description: 'Owner drawings',
            }),
          ],
        }),
      );
    });
    expect(onCompleted).toHaveBeenCalled();
  });

  it('resumes saved draft allocations, warns on high 5110 Bank Charges, and finalizes when balanced', async () => {
    mockGetBankBookBalanceForDate.mockResolvedValue({ bookBalance: 46006 });

    render(
      <BankReconciliationDialog
        open={true}
        onOpenChange={vi.fn()}
        initialRecord={{
          id: 'rec-draft-1',
          period: '2026-12',
          accountCode: '1010',
          statementDate: '2026-12-02',
          statementBalance: 25000,
          bookBalance: 46006,
          variance: -21006,
          status: 'variance',
          draftAllocations: [
            {
              id: 'line-1',
              accountCode: '1250',
              amount: 20500,
              direction: 'outflow',
              description: 'Owner drawings',
            },
          ],
          notes: 'Resuming later',
        }}
        overviewBalances={{ '1010': 45000, '1020': 200, '1030': 0 }}
        allocationAccounts={allocationAccounts}
        today="2026-12-02"
        onCompleted={vi.fn()}
      />,
    );

    await waitFor(() => {
      expect(screen.queryByText(/Loading…/i)).not.toBeInTheDocument();
    });

    // Resumes with Allocation #1 preloaded and shows R 506.00 remaining
    expect(screen.getByDisplayValue('Owner drawings')).toBeInTheDocument();
    expect(screen.getByText(/Amounts do not balance/i)).toBeInTheDocument();

    // Add second line -> pre-fills remaining 506
    fireEvent.click(screen.getByRole('button', { name: /add allocation line/i }));
    const descs = screen.getAllByLabelText(/description/i) as HTMLInputElement[];
    fireEvent.change(descs[1]!, { target: { value: 'Monthly bank fees' } });

    // Switch line #2 to 5110 and verify high warning appears only if > 1000
    const selects = screen.getAllByRole('combobox') as HTMLSelectElement[];
    fireEvent.change(selects[3]!, { target: { value: '5110' } });
    expect(screen.queryByText(/High Bank Charges warning/i)).not.toBeInTheDocument();

    // Now test that if amount > 1000 on 5110, warning displays
    const amts = screen.getAllByLabelText(/amount \(r\)/i) as HTMLInputElement[];
    fireEvent.change(amts[1]!, { target: { value: '1500' } });
    expect(screen.getByText(/High Bank Charges warning/i)).toBeInTheDocument();

    // Click "Use remaining" on line #2 to balance back to exact 506
    const useRemBtns = screen.getAllByRole('button', { name: /use remaining/i });
    fireEvent.click(useRemBtns[1]!);

    await waitFor(() => {
      expect(screen.getByText(/Balanced \(R 0,00 remaining variance\)/i)).toBeInTheDocument();
    });

    const finalizeBtn = screen.getByRole('button', {
      name: /finalize & post reconciliation/i,
    }) as HTMLButtonElement;
    expect(finalizeBtn).not.toBeDisabled();

    fireEvent.click(finalizeBtn);
    await waitFor(() => {
      expect(mockFinalizeBankReconciliation).toHaveBeenCalledWith(
        expect.objectContaining({
          accountCode: '1010',
          statementBalance: 25000,
          allocations: [
            expect.objectContaining({ accountCode: '1250', amount: 20500 }),
            expect.objectContaining({ accountCode: '5110', amount: 506 }),
          ],
        }),
      );
    });
  });

  it('keeps Finalize disabled on deferred account switch until matching balance arrives and handles lookup retry', async () => {
    let resolveSecondLookup!: (val: { bookBalance: number }) => void;
    const secondLookupPromise = new Promise<{ bookBalance: number }>((resolve) => {
      resolveSecondLookup = resolve;
    });

    mockGetBankBookBalanceForDate
      .mockResolvedValueOnce({ bookBalance: 46006 })
      .mockImplementationOnce(() => secondLookupPromise)
      .mockRejectedValueOnce(new Error('Network error'))
      .mockResolvedValueOnce({ bookBalance: 1400 });

    const allWithSavings = [
      ...allocationAccounts,
      { id: 'a1020', code: '1020', name: 'Savings Account', type: 'asset' },
    ];

    const { rerender } = render(
      <BankReconciliationDialog
        open={true}
        onOpenChange={vi.fn()}
        initialRecord={null}
        overviewBalances={{ '1010': 45000, '1020': 200, '1030': 0 }}
        allocationAccounts={allWithSavings}
        today="2026-12-02"
        onCompleted={vi.fn()}
      />,
    );

    await waitFor(() => {
      expect(screen.queryByText(/Loading…/i)).not.toBeInTheDocument();
    });

    // Type 46006 so 1010 balances, plus verify parent re-render does not wipe typed statement balance
    const balInput = screen.getByLabelText(/statement balance/i) as HTMLInputElement;
    fireEvent.change(balInput, { target: { value: '46006' } });

    rerender(
      <BankReconciliationDialog
        open={true}
        onOpenChange={vi.fn()}
        initialRecord={null}
        overviewBalances={{ '1010': 99999, '1020': 200, '1030': 0 }}
        allocationAccounts={allWithSavings}
        today="2026-12-02"
        onCompleted={vi.fn()}
      />,
    );
    expect((screen.getByLabelText(/statement balance/i) as HTMLInputElement).value).toBe('46006');

    const finalizeBtn = screen.getByRole('button', {
      name: /finalize & post reconciliation/i,
    }) as HTMLButtonElement;
    expect(finalizeBtn).not.toBeDisabled();

    // Switch account to 1020 while lookup is deferred -> Finalize MUST immediately disable
    const acctSelect = screen.getAllByRole('combobox')[0]!;
    fireEvent.change(acctSelect, { target: { value: '1020' } });

    expect(screen.getByText(/Loading…/i)).toBeInTheDocument();
    expect(finalizeBtn).toBeDisabled();

    // Update statement balance to match 1020 (1400); Finalize stays disabled until 1020 lookup resolves
    fireEvent.change(screen.getByLabelText(/statement balance/i), { target: { value: '1400' } });
    expect(finalizeBtn).toBeDisabled();

    resolveSecondLookup({ bookBalance: 1400 });
    await waitFor(() => {
      expect(screen.getByText(/Balanced \(R 0,00 remaining variance\)/i)).toBeInTheDocument();
    });
    expect(finalizeBtn).not.toBeDisabled();

    // Trigger date change causing rejected lookup -> shows Retry and disables Finalize
    fireEvent.change(screen.getByLabelText(/statement date/i), {
      target: { value: '2026-12-03' },
    });
    await waitFor(() => {
      expect(screen.getByRole('button', { name: /retry/i })).toBeInTheDocument();
    });
    expect(finalizeBtn).toBeDisabled();

    // Retry succeeds -> recovers Finalize
    fireEvent.click(screen.getByRole('button', { name: /retry/i }));
    await waitFor(() => {
      expect(screen.getByText(/Balanced \(R 0,00 remaining variance\)/i)).toBeInTheDocument();
    });
    expect(finalizeBtn).not.toBeDisabled();
  });
});
