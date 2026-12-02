import type { Metadata } from 'next';
import {
  getTotalRevenue,
  getTotalCashCollected,
  getTotalExpenses,
  getRevenueByDivision,
  getAllIncome,
  getAllExpenses,
  getAllInvoices,
  getTrialBalance,
  getActiveChartAccounts,
  getAllAccountingPeriods,
  getProfitAndLoss,
} from '@pmg/db';
import { SetPageTotal } from '@/components/navigation/page-header-context';
import { formatZAR } from '@/lib/format';
import { FinanceOverviewClient } from './finance-overview-client';

export const dynamic = 'force-dynamic';
export const metadata: Metadata = { title: 'Finance' };

export default async function FinanceOverviewPage({
  searchParams,
}: {
  searchParams: Promise<{ period?: string }>;
}) {
  const params = await searchParams;
  const period = params?.period;

  const [
    revenue,
    cashCollected,
    expenses,
    revenueByDivision,
    incomeData,
    expenseData,
    invoiceData,
    trialBalance,
    allAccounts,
    allPeriods,
    profitAndLoss,
  ] = await Promise.all([
    getTotalRevenue(period),
    getTotalCashCollected(period),
    getTotalExpenses(period),
    getRevenueByDivision(period),
    getAllIncome({}, { page: 1, pageSize: 5 }),
    getAllExpenses({}, { page: 1, pageSize: 5 }),
    getAllInvoices({}, { page: 1, pageSize: 5 }),
    getTrialBalance(period),
    getActiveChartAccounts(),
    getAllAccountingPeriods(),
    getProfitAndLoss(period),
  ]);

  const profitPool = revenue - expenses;
  const collectionRate = revenue > 0 ? Math.min(100, (cashCollected / revenue) * 100) : 0;

  const chequeBalance = trialBalance.find((r) => r.accountCode === '1010')?.balance ?? 0;
  const savingsBalance = trialBalance.find((r) => r.accountCode === '1020')?.balance ?? 0;
  const accountsReceivableBalance =
    trialBalance.find((r) => r.accountCode === '1100')?.balance ?? 0;

  // Live (all-time) bank balances for the transfer dialog — independent of the period filter
  const liveTrialBalance = period ? await getTrialBalance() : trialBalance;
  const liquidAccounts = allAccounts
    .filter((a) => a.type === 'asset' && ['1010', '1020', '1030'].includes(a.code))
    .map((a) => ({
      id: a.id,
      code: a.code,
      name: a.name,
      balance: liveTrialBalance.find((r) => r.accountCode === a.code)?.balance ?? 0,
    }));

  const periodList = allPeriods.map((p) => p.period);

  return (
    <div className="flex flex-col gap-6">
      <SetPageTotal
        value={`Net ${formatZAR(profitAndLoss.netProfit)}`}
        variant={profitAndLoss.netProfit >= 0 ? 'green' : 'red'}
      />

      <div>
        <h2 className="text-lg font-semibold">Finance Overview</h2>
        <p className="text-sm text-muted-foreground">
          Cash liquidity, operational spend, division revenue, and treasury management.
        </p>
      </div>

      <FinanceOverviewClient
        periods={periodList}
        selectedPeriod={period || ''}
        summary={{ revenue, cashCollected, expenses, profitPool, collectionRate }}
        liquidBalances={{ cheque: chequeBalance, savings: savingsBalance }}
        liquidAccounts={liquidAccounts}
        accountsReceivableBalance={accountsReceivableBalance}
        profitAndLoss={profitAndLoss}
        revenueByDivision={revenueByDivision}
        recentInvoices={invoiceData.data.map((inv) => ({
          id: inv.id,
          documentNumber: inv.documentNumber,
          clientName: inv.clientName,
          divisionName: inv.divisionName,
          invoiceDate: inv.invoiceDate,
          dueDate: inv.dueDate,
          status: inv.status,
          total: Number(inv.total),
        }))}
        recentIncome={incomeData.data.map((r) => ({
          id: r.id,
          date: r.date,
          description: r.description,
          amount: Number(r.amount),
          divisionName: r.divisionName,
        }))}
        recentExpenses={expenseData.data.map((r) => ({
          id: r.id,
          date: r.date,
          description: r.description,
          amount: Number(r.amount),
          category: r.category,
        }))}
      />
    </div>
  );
}
