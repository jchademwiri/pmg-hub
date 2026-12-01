'use client';

import { useState } from 'react';
import { SankeyDiagram } from '@/components/reports/sankey-diagram';
import { FinancialDrilldownSheet } from '@/components/insights/financial-drilldown-sheet';
import type { DrilldownType } from '@/app/actions/drilldown';
import type { MonthlyFinancials, BucketBalances } from '@/lib/financial';

interface AnalysisProfitTabProps {
  revenue: number;
  expenses: number;
  pmgShare?: number;
  profitPool: number;
  ledgerBalances?: BucketBalances;
  monthlyFinancials?: MonthlyFinancials[];
  currentPeriod: string;
}

const nodeToDrillType: Record<string, DrilldownType> = {
  gross: 'revenue',
  net: 'revenue',
  pmg: 'pmg_share',
  expenses: 'expenses',
  pool: 'revenue',
};

export function AnalysisProfitTab({
  revenue,
  expenses,
  pmgShare = 0,
  profitPool,
  ledgerBalances,
  currentPeriod,
}: AnalysisProfitTabProps) {
  const [drillOpen, setDrillOpen] = useState(false);
  const [drillPeriod, setDrillPeriod] = useState<string | null>(null);
  const [drillType, setDrillType] = useState<DrilldownType | null>(null);

  const openDrill = (type: DrilldownType, period: string) => {
    setDrillType(type);
    setDrillPeriod(period);
    setDrillOpen(true);
  };

  return (
    <>
      <FinancialDrilldownSheet
        open={drillOpen}
        onOpenChange={setDrillOpen}
        period={drillPeriod}
        drillType={drillType}
      />
      <div className="min-h-[400px]">
        <SankeyDiagram
          revenue={revenue}
          expenses={expenses}
          pmgShare={pmgShare}
          profitPool={profitPool}
          ledgerBalances={ledgerBalances}
          onNodeClick={(nodeId) => {
            const type = nodeToDrillType[nodeId];
            if (type) openDrill(type, currentPeriod);
          }}
        />
      </div>
    </>
  );
}
