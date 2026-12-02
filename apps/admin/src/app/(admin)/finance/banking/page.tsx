import type { Metadata } from 'next';
import {
  formatFiscalYearLabel,
  getActiveChartAccounts,
  getBankingOverview,
  getCurrentFiscalYear,
  getGovernanceOverview,
} from '@pmg/db';
import { SetPageTotal } from '@/components/navigation/page-header-context';
import { formatZAR, getSASTToday } from '@/lib/format';
import { BankingClient } from './banking-client';

export const dynamic = 'force-dynamic';
export const metadata: Metadata = { title: 'Banking & Reconciliation' };

export default async function BankingPage() {
  const today = getSASTToday();
  const currentFy = getCurrentFiscalYear(today);

  const [overview, allAccounts, governance] = await Promise.all([
    getBankingOverview(),
    getActiveChartAccounts(),
    getGovernanceOverview(currentFy, today),
  ]);

  const balanceByCode: Record<string, number> = {
    '1010': overview.chequeBalance,
    '1020': overview.savingsBalance,
    '1030': overview.taxReserveBalance,
  };
  const liquidAccounts = allAccounts
    .filter((a) => a.type === 'asset' && ['1010', '1020', '1030'].includes(a.code))
    .map((a) => ({ id: a.id, code: a.code, name: a.name, balance: balanceByCode[a.code] ?? 0 }));

  const balanceSheetOrder = new Map([
    ['1250', 1],
    ['3010', 2],
    ['3020', 3],
    ['1010', 4],
    ['1020', 5],
    ['1030', 6],
  ]);

  const allocationAccounts = allAccounts
    .filter(
      (a) =>
        a.isPostingAccount &&
        (balanceSheetOrder.has(a.code) || a.type === 'expense' || a.code === '4030'),
    )
    .map((a) => ({
      id: a.id,
      code: a.code,
      name: a.name,
      type: a.type,
    }))
    .sort((a, b) => {
      const aBs = balanceSheetOrder.get(a.code) ?? 999;
      const bBs = balanceSheetOrder.get(b.code) ?? 999;
      if (aBs !== bBs) return aBs - bBs;
      if (a.type !== b.type) {
        if (a.type === 'expense') return -1;
        if (b.type === 'expense') return 1;
      }
      return a.code.localeCompare(b.code);
    });

  return (
    <div className="flex flex-col gap-6">
      <SetPageTotal
        value={`Spendable ${formatZAR(overview.trueSpendableCash)}`}
        variant={overview.trueSpendableCash >= 0 ? 'green' : 'red'}
      />

      <div>
        <h2 className="text-lg font-semibold">Banking &amp; Reconciliation</h2>
        <p className="text-sm text-muted-foreground">
          Live bank balances, True Spendable Cash, ISO 9001 monthly reconciliation, and
          Director&apos;s Loan tracking.
        </p>
      </div>

      <BankingClient
        overview={{
          ...overview,
          reconciliations: overview.reconciliations.map((r) => ({
            id: r.id,
            period: r.period,
            accountCode: r.accountCode,
            statementDate: r.statementDate,
            statementBalance: Number(r.statementBalance),
            bookBalance: Number(r.bookBalance),
            variance: Number(r.variance),
            status: r.status,
            draftAllocations: Array.isArray(r.draftAllocations) ? r.draftAllocations : [],
            notes: r.notes,
          })),
        }}
        liquidAccounts={liquidAccounts}
        allocationAccounts={allocationAccounts}
        governance={governance}
        fyLabel={formatFiscalYearLabel(currentFy)}
        today={today}
      />
    </div>
  );
}
