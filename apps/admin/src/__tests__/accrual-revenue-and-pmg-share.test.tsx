import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { CloseMonthWizard } from '@/components/dashboard/close-month-wizard';
import { KpiGrid } from '@/components/dashboard/kpi-grid';
import { RevenueTrendChart } from '@/components/analysis/revenue-trend-chart';
import { WaterfallChart } from '@/components/reports/waterfall-chart';
import { SankeyDiagram } from '@/components/reports/sankey-diagram';

// ── Mocks for CloseMonthWizard & payment posting ──────────────────────────────
vi.mock('next/navigation', () => ({
  useRouter: vi.fn().mockReturnValue({ refresh: vi.fn(), push: vi.fn(), replace: vi.fn() }),
  usePathname: vi.fn().mockReturnValue('/dashboard'),
  useSearchParams: vi.fn().mockReturnValue(new URLSearchParams()),
}));

vi.mock('@/app/actions/snapshots', () => ({
  closeMonth: vi.fn().mockResolvedValue({}),
  runPreCloseChecks: vi.fn().mockResolvedValue({
    uncategorizedExpenses: 0,
    draftInvoices: 0,
    incomeTotal: 5000,
    expenseTotal: 699,
    bankReconciled: true,
    bankChequeStatus: 'reconciled',
  }),
}));

vi.mock('sonner', () => ({
  toast: { success: vi.fn(), error: vi.fn() },
}));

// Mock ResponsiveContainer in Recharts so RevenueTrendChart renders in jsdom
vi.mock('recharts', async (importOriginal) => {
  const actual = await importOriginal<typeof import('recharts')>();
  return {
    ...actual,
    ResponsiveContainer: ({ children }: { children: React.ReactNode }) => (
      <div style={{ width: 800, height: 400 }}>{children}</div>
    ),
  };
});

describe('Task 1: Accrual Revenue Migration & PMG Share (25%) Deprecation', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  describe('CloseMonthWizard review tiles', () => {
    it('displays Accrual Revenue, GL Expenses, Cash Collected (with Collection Rate %), and Net Profit without PMG Share', () => {
      render(
        <CloseMonthWizard
          open={true}
          onOpenChange={vi.fn()}
          period="2026-11"
          summary={{
            revenue: 10150,
            cashCollected: 5000,
            expenses: 699,
            pmgShare: 0,
            profitPool: 9451,
            collectionRate: (5000 / 10150) * 100,
          }}
        />,
      );

      expect(screen.getByText('Revenue (Invoiced / Accrual)')).toBeInTheDocument();
      expect(screen.getByText('Expenses (GL)')).toBeInTheDocument();
      expect(screen.getByText('Cash Collected')).toBeInTheDocument();
      expect(screen.getByText('49.3% collected')).toBeInTheDocument();
      expect(screen.getByText('Net Profit (Accrual)')).toBeInTheDocument();
      expect(screen.queryByText(/PMG Share/i)).not.toBeInTheDocument();
    });

    it('blocks closing when bank reconciliation is incomplete and enables submit when all checks pass', async () => {
      const { runPreCloseChecks } = await import('@/app/actions/snapshots');
      vi.mocked(runPreCloseChecks).mockResolvedValueOnce({
        uncategorizedExpenses: 0,
        draftInvoices: 0,
        incomeTotal: 5000,
        expenseTotal: 699,
        bankReconciled: false,
        bankChequeStatus: 'missing',
        bankSavingsStatus: 'missing',
      });

      const { unmount } = render(
        <CloseMonthWizard
          open={true}
          onOpenChange={vi.fn()}
          period="2026-11"
          summary={{
            revenue: 10150,
            cashCollected: 5000,
            expenses: 699,
            pmgShare: 0,
            profitPool: 9451,
            collectionRate: 49.3,
          }}
        />,
      );

      fireEvent.click(screen.getByRole('button', { name: /Continue/i }));
      const closeBtnBlocked = await screen.findByRole('button', { name: /Close November 2026/i });
      expect(closeBtnBlocked).toBeDisabled();
      expect(screen.getByText('Resolve all checks before closing')).toBeInTheDocument();
      expect(screen.getByText(/1010 Cheque Account/)).toBeInTheDocument();
      unmount();

      vi.mocked(runPreCloseChecks).mockResolvedValueOnce({
        uncategorizedExpenses: 0,
        draftInvoices: 0,
        incomeTotal: 5000,
        expenseTotal: 699,
        bankReconciled: true,
        bankChequeStatus: 'reconciled',
        bankSavingsStatus: 'reconciled',
      });

      render(
        <CloseMonthWizard
          open={true}
          onOpenChange={vi.fn()}
          period="2026-11"
          summary={{
            revenue: 10150,
            cashCollected: 5000,
            expenses: 699,
            pmgShare: 0,
            profitPool: 9451,
            collectionRate: 49.3,
          }}
        />,
      );

      fireEvent.click(screen.getByRole('button', { name: /Continue/i }));
      const closeBtnReady = await screen.findByRole('button', { name: /Close November 2026/i });
      expect(closeBtnReady).not.toBeDisabled();
      expect(screen.getByText('November 2026 is ready to close')).toBeInTheDocument();
      expect(
        screen.getByText(/1010 Cheque Account and 1020 Savings Account are reconciled/),
      ).toBeInTheDocument();
    });
  });

  describe('KpiGrid', () => {
    it('replaces PMG Share (25%) with Cash Collected and Collection Rate %', () => {
      render(
        <KpiGrid
          summary={{
            revenue: 10150,
            cashCollected: 5000,
            expenses: 699,
            pmgShare: 0,
            profitPool: 9451,
            collectionRate: (5000 / 10150) * 100,
          }}
          deltas={null}
          previousSummary={null}
        />,
      );

      expect(screen.getByText('Total Revenue')).toBeInTheDocument();
      expect(screen.getByText('Operating Profit')).toBeInTheDocument();
      expect(screen.getByText('Operating Expenses')).toBeInTheDocument();
      expect(screen.getByText('Cash Collected')).toBeInTheDocument();
      expect(screen.getByText('49.3% collected')).toBeInTheDocument();
      expect(screen.queryByText(/PMG Share/i)).not.toBeInTheDocument();
    });
  });

  describe('RevenueTrendChart Accrual vs Cash toggle', () => {
    const accrualData = [{ month: 'Nov', monthIndex: 11, 2026: 10150, 2025: 8000, 2024: 6000 }];
    const cashData = [{ month: 'Nov', monthIndex: 11, 2026: 5000, 2025: 7500, 2024: 5800 }];

    it('defaults to Accrual Revenue and toggles cleanly to Cash Collected', () => {
      render(
        <RevenueTrendChart
          data={accrualData}
          cashData={cashData}
          currentYear={2026}
          currentMonth={11}
          sastYear={2026}
        />,
      );

      const accrualBtn = screen.getByRole('button', { name: 'Accrual Revenue' });
      const cashBtn = screen.getByRole('button', { name: 'Cash Collected' });
      expect(accrualBtn).toBeInTheDocument();
      expect(cashBtn).toBeInTheDocument();

      fireEvent.click(cashBtn);
      expect(cashBtn.className).toContain('bg-background');

      fireEvent.click(accrualBtn);
      expect(accrualBtn.className).toContain('bg-background');
    });
  });

  describe('WaterfallChart & SankeyDiagram without PMG Share subtraction', () => {
    it('WaterfallChart displays Accrual Revenue and Net Profit without PMG Share bar when pmgShare=0', () => {
      const { container } = render(
        <WaterfallChart revenue={10150} expenses={699} pmgShare={0} profitPool={9451} />,
      );

      expect(container.textContent).toContain('Accrual Revenue');
      expect(container.textContent).toContain('Net Profit (Accrual)');
      expect(container.textContent).not.toContain('PMG Share');
    });

    it('SankeyDiagram retains full profitPool without subtracting PMG Share when pmgShare=0', () => {
      const { container } = render(
        <SankeyDiagram revenue={10150} expenses={699} pmgShare={0} profitPool={9451} />,
      );

      expect(container.textContent).toContain('Accrual Revenue');
      expect(container.textContent).toContain('Retained Profit');
      expect(container.textContent).not.toContain('PMG Share');
    });
  });
});
