import { describe, it, expect, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import React from 'react';
import type { ExpenseRow } from '@pmg/db';
import { ExpenseTable } from '@/components/expenses/expense-table';

const mockEntry: ExpenseRow = {
  id: 'exp-1',
  date: '2026-12-01',
  divisionId: 'div-1',
  divisionName: 'Playhouse Media Group',
  clientId: 'cli-1',
  clientName: 'Acme Corp',
  category: 'General',
  description: 'printing',
  amount: '500.00',
  receiptUrl: '/api/receipts?key=receipts%2Fslip.jpg',
  receiptFileName: 'slip.jpg',
  receiptFileSize: '12000',
  createdAt: new Date('2026-12-01T08:00:00Z'),
  updatedAt: null,
};

const baseProps = {
  entries: [mockEntry],
  divisions: [{ id: 'div-1', name: 'Playhouse Media Group' }],
  categories: ['General', 'Printing'],
  clients: [{ id: 'cli-1', name: 'Acme Corp' }],
  deleteAction: vi.fn().mockResolvedValue({}),
  minDate: '2026-03-01',
};

describe('ExpenseTable Edit Modal', () => {
  it('opens the shared Edit Expense modal with pre-filled values and inline receipt preview', async () => {
    const user = userEvent.setup();
    render(<ExpenseTable {...baseProps} updateAction={vi.fn().mockResolvedValue({})} />);

    await user.click(screen.getByRole('button', { name: /edit/i }));

    expect(screen.getByRole('heading', { name: /edit expense/i })).toBeInTheDocument();
    expect(screen.getByDisplayValue('2026-12-01')).toBeInTheDocument();
    expect(screen.getByDisplayValue('printing')).toBeInTheDocument();
    expect(screen.getByDisplayValue('500.00')).toBeInTheDocument();
    expect(screen.getByRole('img', { name: 'slip.jpg' })).toHaveAttribute(
      'src',
      '/api/receipts?key=receipts%2Fslip.jpg',
    );
    expect(screen.getByRole('link', { name: /open/i })).toHaveAttribute(
      'href',
      '/api/receipts?key=receipts%2Fslip.jpg',
    );
  });

  it('submits updated values and closes modal on success', async () => {
    const updateAction = vi.fn().mockResolvedValue({});
    const user = userEvent.setup();
    render(<ExpenseTable {...baseProps} updateAction={updateAction} />);

    await user.click(screen.getByRole('button', { name: /edit/i }));
    const descInput = screen.getByDisplayValue('printing');
    await user.clear(descInput);
    await user.type(descInput, 'PostNet printing');
    await user.click(screen.getByRole('button', { name: /save changes/i }));

    await waitFor(() => {
      expect(updateAction).toHaveBeenCalledTimes(1);
    });
    const [calledId, calledFd] = updateAction.mock.calls[0] as [string, FormData];
    expect(calledId).toBe('exp-1');
    expect(calledFd.get('description')).toBe('PostNet printing');
    expect(calledFd.get('amount')).toBe('500.00');
    expect(calledFd.get('divisionId')).toBe('div-1');
    expect(calledFd.get('category')).toBe('General');

    await waitFor(() => {
      expect(screen.queryByRole('heading', { name: /edit expense/i })).not.toBeInTheDocument();
    });
  });

  it('keeps the modal open and shows error alert when update fails', async () => {
    const updateAction = vi.fn().mockResolvedValue({ error: 'Period is closed.' });
    const user = userEvent.setup();
    render(<ExpenseTable {...baseProps} updateAction={updateAction} />);

    await user.click(screen.getByRole('button', { name: /edit/i }));
    await user.click(screen.getByRole('button', { name: /save changes/i }));

    expect(await screen.findByText('Period is closed.')).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: /edit expense/i })).toBeInTheDocument();
  });
});
