'use client';

import React from 'react';
import Link from 'next/link';
import { Card, CardHeader, CardContent } from '@/components/ui/card';
import { formatZAR } from '@/lib/format';
import { summarizeAging } from '@/lib/aging-summary';
import { ShieldCheck, Clock, AlertTriangle, AlertCircle, LucideIcon } from 'lucide-react';
import type { AgingRow } from '@pmg/db';

interface AgingReportGridProps {
  data: AgingRow[];
}

interface BucketTheme {
  colorClass: string;
  bgClass: string;
  borderClass: string;
  icon: LucideIcon;
}

const BUCKET_THEMES: Record<string, BucketTheme> = {
  current: {
    colorClass: 'text-emerald-600 dark:text-emerald-400',
    bgClass: 'bg-emerald-500/5',
    borderClass: 'border-emerald-500/20',
    icon: ShieldCheck,
  },
  '1_14': {
    colorClass: 'text-amber-500 dark:text-amber-400',
    bgClass: 'bg-amber-500/5',
    borderClass: 'border-amber-500/20',
    icon: Clock,
  },
  '15_30': {
    colorClass: 'text-orange-500 dark:text-orange-400',
    bgClass: 'bg-orange-500/5',
    borderClass: 'border-orange-500/20',
    icon: Clock,
  },
  '31_60': {
    colorClass: 'text-rose-500 dark:text-rose-400',
    bgClass: 'bg-rose-500/5',
    borderClass: 'border-rose-500/20',
    icon: AlertTriangle,
  },
  '61_plus': {
    colorClass: 'text-red-600 dark:text-red-400',
    bgClass: 'bg-red-500/5',
    borderClass: 'border-red-500/20',
    icon: AlertCircle,
  },
};

export function AgingReportGrid({ data = [] }: AgingReportGridProps) {
  const { totalOutstanding } = summarizeAging(data);

  return (
    <div className="space-y-3">
      {/* Section Header */}
      <div className="flex items-center justify-between">
        <Link
          href="/billing/aging"
          className="text-xs font-semibold text-muted-foreground uppercase tracking-wider hover:text-foreground transition-colors"
        >
          Accounts Receivable Ageing
        </Link>
        <Link
          href="/billing/aging"
          className="text-xs text-muted-foreground bg-muted hover:bg-muted/80 border border-border px-2.5 py-1 rounded-full font-medium transition-colors"
        >
          Total Expected:{' '}
          <span className="font-bold text-emerald-600">{formatZAR(totalOutstanding)}</span>
        </Link>
      </div>

      {/* Grid of 5 Buckets */}
      <div className="grid grid-cols-2 gap-4 sm:grid-cols-3 lg:grid-cols-5">
        {data.map((r) => {
          const theme = BUCKET_THEMES[r.bucket] || BUCKET_THEMES.current;
          const Icon = theme.icon;
          const hasTotal = r.total > 0;

          return (
            <Link href={`/billing/aging?filter=${r.bucket}`} key={r.bucket} className="block group">
              <Card
                size="sm"
                className={`rounded-xl border transition-all duration-200 group-hover:scale-[1.01] group-hover:border-primary/20 group-hover:shadow-sm ${theme.borderClass} ${theme.bgClass} shadow-none cursor-pointer`}
              >
                <CardHeader className="pb-1.5 pt-4 px-4">
                  <div className="flex items-center justify-between">
                    <span
                      className={`text-[10px] font-bold uppercase tracking-wider ${theme.colorClass} opacity-85 group-hover:underline`}
                    >
                      {r.label}
                    </span>
                    <Icon className={`size-3.5 ${theme.colorClass}`} />
                  </div>
                </CardHeader>
                <CardContent className="pb-4 pt-1 px-4 space-y-1">
                  <p
                    className={`text-base font-bold tabular-nums tracking-tight xl:text-xl ${hasTotal ? theme.colorClass : 'text-muted-foreground/40'}`}
                  >
                    {formatZAR(r.total)}
                  </p>
                  <p className="text-xs text-muted-foreground">
                    <span className={hasTotal ? 'font-medium text-foreground/75' : 'opacity-55'}>
                      {r.count} {r.count === 1 ? 'invoice' : 'invoices'}
                    </span>
                  </p>
                </CardContent>
              </Card>
            </Link>
          );
        })}
      </div>
    </div>
  );
}
