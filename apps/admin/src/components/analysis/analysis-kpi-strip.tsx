'use client';

import { BillingKpiCard } from '@/components/billing/billing-kpi-card';
import { formatZAR } from '@/lib/format';
import { TrendingUp, TrendingDown, Minus, Wallet, PiggyBank, FileClock } from 'lucide-react';

export interface AnalysisKpiData {
  ytd: {
    currentRevenue: number;
    priorRevenue: number;
    growthRatePercent: number;
    currentCashCollected?: number;
    priorCashCollected?: number;
    collectionRate?: number;
    currentExpenses?: number;
    operatingProfit?: number;
    operatingMarginPercent?: number;
  };
  averages?: {
    currentAvgInvoice: number;
    priorAvgInvoice: number;
    invoiceMomGrowth?: number;
    currentAvgTransaction: number;
    priorAvgTransaction?: number;
    transactionMomGrowth?: number;
  };
  pipeline: {
    outstandingAR?: number;
    pendingQuotes?: number;
    acceptedQuotes?: number;
    totalPotential: number;
  };
}

export interface AnalysisKpiStripProps {
  overview?: AnalysisKpiData;
  data?: AnalysisKpiData;
}

export function AnalysisKpiStrip({ overview, data }: AnalysisKpiStripProps) {
  const ov = overview ?? data;
  if (!ov) return null;

  const {
    currentRevenue,
    priorRevenue,
    growthRatePercent,
    currentCashCollected = 0,
    priorCashCollected = 0,
    collectionRate = currentRevenue > 0
      ? Math.min(100, (currentCashCollected / currentRevenue) * 100)
      : 0,
    currentExpenses = 0,
    operatingProfit = currentRevenue - currentExpenses,
    operatingMarginPercent = currentRevenue > 0 ? (operatingProfit / currentRevenue) * 100 : 0,
  } = ov.ytd;

  let GrowthIcon = Minus;
  let growthVariant: 'emerald' | 'rose' | 'blue' = 'blue';

  if (growthRatePercent >= 5) {
    GrowthIcon = TrendingUp;
    growthVariant = 'emerald';
  } else if (growthRatePercent <= -5) {
    GrowthIcon = TrendingDown;
    growthVariant = 'rose';
  }

  const outstandingAR = ov.pipeline.outstandingAR ?? ov.pipeline.totalPotential;
  const acceptedQuotes = ov.pipeline.acceptedQuotes ?? 0;
  const pendingQuotes = ov.pipeline.pendingQuotes ?? 0;

  return (
    <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 md:gap-4">
      {/* 1. YTD Revenue (Accrual) */}
      <BillingKpiCard
        title="YTD Revenue (Accrual)"
        value={formatZAR(currentRevenue)}
        badge={`${growthRatePercent > 0 ? '+' : ''}${growthRatePercent.toFixed(1)}% YoY`}
        subtitle={<span>vs {formatZAR(priorRevenue)} prior YTD</span>}
        icon={GrowthIcon}
        variant={growthVariant}
        tooltip="Year-to-date accrual revenue (posted GL revenue post-cutover, net invoiced pre-cutover)"
      />

      {/* 2. YTD Cash Collected */}
      <BillingKpiCard
        title="YTD Cash Collected"
        value={formatZAR(currentCashCollected)}
        badge={`${collectionRate.toFixed(1)}% collected`}
        subtitle={<span>vs {formatZAR(priorCashCollected)} prior YTD</span>}
        icon={Wallet}
        variant="blue"
        tooltip="Year-to-date cash receipts collected from clients and collection rate vs accrual revenue"
      />

      {/* 3. YTD Operating Profit */}
      <BillingKpiCard
        title="YTD Operating Profit"
        value={formatZAR(operatingProfit)}
        badge={`${operatingMarginPercent.toFixed(1)}% margin`}
        subtitle={<span>OpEx: {formatZAR(currentExpenses)}</span>}
        icon={PiggyBank}
        variant={operatingProfit >= 0 ? 'emerald' : 'rose'}
        tooltip="Year-to-date accrual revenue minus operating expenses (excl. Director Remuneration & Tax)"
      />

      {/* 4. Outstanding AR */}
      <BillingKpiCard
        title="Outstanding AR"
        value={formatZAR(outstandingAR)}
        badge="Unpaid invoices"
        subtitle={
          <span>
            Accepted quotes: {formatZAR(acceptedQuotes)} · Sent: {formatZAR(pendingQuotes)}
          </span>
        }
        icon={FileClock}
        variant={outstandingAR > 0 ? 'amber' : 'emerald'}
        tooltip="Unpaid balance on issued, partially paid, and overdue invoices (separate from open quotes)"
      />
    </div>
  );
}
