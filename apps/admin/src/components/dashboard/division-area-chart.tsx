'use client';

import { useEffect, useMemo, useState } from 'react';
import { Bar, ComposedChart, Line, CartesianGrid, ReferenceLine, XAxis, YAxis } from 'recharts';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import {
  ChartContainer,
  ChartLegend,
  ChartLegendContent,
  ChartTooltip,
  ChartTooltipContent,
  type ChartConfig,
} from '@/components/ui/chart';
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectLabel,
  SelectSeparator,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { formatZAR, fmtMonthYear, getSASTParts } from '@/lib/format';
import type { MonthlyBudgetChartRow } from '@/lib/financial';

export type ChartPeriodOption = 'ytd' | 'this_fy' | 'prev_fy' | 'last_12m' | `fy:${number}`;
export type ChartTypeOption = 'line' | 'bar' | 'both';

export const PERIOD_STORAGE_KEY = 'pmg:dashboard-chart-period';
export const CHART_TYPE_STORAGE_KEY = 'pmg:dashboard-chart-type';

type Props = {
  data: MonthlyBudgetChartRow[];
  seriesByYear?: Record<number, MonthlyBudgetChartRow[]>;
  fiscalYear?: number;
};

const BAR_SERIES = [
  { key: 'invoiced', label: 'Revenue', color: 'var(--chart-1)' },
  { key: 'revenue', label: 'Cash Receipts', color: 'oklch(0.72 0.16 150)' },
  { key: 'ar', label: 'Accounts Receivable', color: 'oklch(0.62 0.19 293)' },
  { key: 'expenses', label: 'Expenses', color: 'var(--chart-expense)' },
] as const;

const LINE_SERIES = [
  {
    key: 'invoiced',
    label: 'Revenue',
    color: 'var(--chart-1)',
    yAxisId: 'left' as const,
    dashed: false,
  },
  {
    key: 'profit',
    label: 'Net Cash',
    color: 'oklch(0.696 0.17 162.48)',
    yAxisId: 'left' as const,
    dashed: false,
  },
  {
    key: 'expenses',
    label: 'Expenses',
    color: 'var(--chart-expense)',
    yAxisId: 'left' as const,
    dashed: false,
  },
  {
    key: 'profitMargin',
    label: 'Cash Margin',
    color: 'oklch(0.75 0.15 75)',
    yAxisId: 'right' as const,
    dashed: true,
  },
] as const;

const chartConfig: ChartConfig = Object.fromEntries([
  ...BAR_SERIES.map((item) => [
    item.key,
    { label: item.key === 'ar' ? 'AR' : item.label, color: item.color },
  ]),
  ...LINE_SERIES.map((item) => [item.key, { label: item.label, color: item.color }]),
]);

// On phones the chart drops AR and the dual-axis profitability lines and shows
// the last six months of flows, which stay legible without horizontal scrolling.
const COMPACT_BAR_SERIES = BAR_SERIES.filter(
  (item) => item.key === 'invoiced' || item.key === 'revenue' || item.key === 'expenses',
);

function useIsCompactChart() {
  const [isCompact, setIsCompact] = useState(false);

  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return;
    const mediaQuery = window.matchMedia('(max-width: 1279px)');
    const sync = () => setIsCompact(mediaQuery.matches);
    sync();
    mediaQuery.addEventListener('change', sync);
    return () => mediaQuery.removeEventListener('change', sync);
  }, []);

  return isCompact;
}

function formatYAxis(value: number) {
  if (Math.abs(value) >= 1000) return `R${Math.round(value / 1000)}k`;
  return `R${value}`;
}

const MONTH_ABBR = [
  'Jan',
  'Feb',
  'Mar',
  'Apr',
  'May',
  'Jun',
  'Jul',
  'Aug',
  'Sep',
  'Oct',
  'Nov',
  'Dec',
];

// Month-only (no year) keeps X-axis ticks short enough to stay legible on narrow screens;
// the year range is shown in the card subtitle and in the tooltip on hover.
function formatXAxisTick(month: string) {
  const [, m] = month.split('-');
  return MONTH_ABBR[Number(m) - 1] ?? month;
}

function buildEmptyYearSeries(fy: number): MonthlyBudgetChartRow[] {
  return Array.from({ length: 12 }, (_, i) => {
    const d = new Date(fy, 2 + i, 1);
    const m = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
    return { month: m, revenue: 0, invoiced: 0, expenses: 0, ar: 0 };
  });
}

function hasRowActivity(row: MonthlyBudgetChartRow): boolean {
  return row.revenue > 0 || row.invoiced > 0 || row.expenses > 0 || row.ar > 0;
}

function isValidSavedPeriod(
  val: string | null,
  prevHasData: boolean,
  seriesByYear?: Record<number, MonthlyBudgetChartRow[]>,
): val is ChartPeriodOption {
  if (!val) return false;
  if (val === 'ytd' || val === 'this_fy' || val === 'last_12m') return true;
  if (val === 'prev_fy') return prevHasData;
  if (val.startsWith('fy:')) {
    const yr = Number(val.slice(3));
    return (
      Number.isInteger(yr) &&
      Boolean(seriesByYear && yr in seriesByYear && seriesByYear[yr]?.some(hasRowActivity))
    );
  }
  return false;
}

export function DivisionAreaChart({ data, seriesByYear, fiscalYear }: Props) {
  const { currentMonthStr, resolvedFiscalYear } = useMemo(() => {
    const { year, month } = getSASTParts();
    return {
      currentMonthStr: `${year}-${String(month + 1).padStart(2, '0')}`,
      resolvedFiscalYear: fiscalYear ?? (month < 2 ? year - 1 : year),
    };
  }, [fiscalYear]);

  const thisFySeries = useMemo(() => {
    const fromMap = seriesByYear?.[resolvedFiscalYear];
    if (fromMap && fromMap.length > 0) return fromMap;
    if (data.length > 0) return data;
    return buildEmptyYearSeries(resolvedFiscalYear);
  }, [data, resolvedFiscalYear, seriesByYear]);

  const prevFySeries = useMemo(() => {
    const fromMap = seriesByYear?.[resolvedFiscalYear - 1];
    if (fromMap && fromMap.length > 0) return fromMap;
    return buildEmptyYearSeries(resolvedFiscalYear - 1);
  }, [resolvedFiscalYear, seriesByYear]);

  const prevFyHasData = useMemo(() => prevFySeries.some(hasRowActivity), [prevFySeries]);

  // Historical financial years older than Previous Fiscal Year that actually have data, sorted newest first
  const historicalYears = useMemo(() => {
    if (!seriesByYear) return [];
    return Object.keys(seriesByYear)
      .map(Number)
      .filter(
        (y) =>
          Number.isFinite(y) &&
          y < resolvedFiscalYear - 1 &&
          Boolean(seriesByYear[y]?.some(hasRowActivity)),
      )
      .sort((a, b) => b - a);
  }, [resolvedFiscalYear, seriesByYear]);

  // Smart default: if This FY has < 2 active elapsed months and Previous FY has data
  // (e.g. in March at the start of a new FY), default to Last 12 Months.
  const defaultPeriod = useMemo<ChartPeriodOption>(() => {
    const activeElapsedCount = thisFySeries.filter(
      (row) => row.month <= currentMonthStr && hasRowActivity(row),
    ).length;
    if (activeElapsedCount < 2 && prevFyHasData) {
      return 'last_12m';
    }
    return 'this_fy';
  }, [currentMonthStr, prevFyHasData, thisFySeries]);

  const [period, setPeriod] = useState<ChartPeriodOption>(defaultPeriod);
  const [chartType, setChartType] = useState<ChartTypeOption>('bar');
  const isCompact = useIsCompactChart();

  // Restore saved period preference from localStorage on mount
  useEffect(() => {
    try {
      const savedPeriod = window.localStorage.getItem(PERIOD_STORAGE_KEY);
      if (isValidSavedPeriod(savedPeriod, prevFyHasData, seriesByYear)) {
        setPeriod(savedPeriod);
      } else {
        setPeriod(defaultPeriod);
      }
    } catch {
      // Ignore storage access errors in restricted environments
    }
  }, [defaultPeriod, prevFyHasData, seriesByYear]);

  // Restore saved chart type ('line' | 'bar' | 'both') from localStorage on mount
  useEffect(() => {
    try {
      const savedChartType = window.localStorage.getItem(CHART_TYPE_STORAGE_KEY);
      if (savedChartType === 'line' || savedChartType === 'bar' || savedChartType === 'both') {
        setChartType(savedChartType);
      }
    } catch {
      // Ignore storage access errors in restricted environments
    }
  }, []);

  const handlePeriodChange = (next: string) => {
    const nextPeriod = next as ChartPeriodOption;
    setPeriod(nextPeriod);
    try {
      window.localStorage.setItem(PERIOD_STORAGE_KEY, nextPeriod);
    } catch {
      // Ignore storage write errors
    }
  };

  const handleChartTypeChange = (next: ChartTypeOption) => {
    setChartType(next);
    try {
      window.localStorage.setItem(CHART_TYPE_STORAGE_KEY, next);
    } catch {
      // Ignore storage write errors
    }
  };

  // Resolve the series for the selected period
  const activeSeries = useMemo<MonthlyBudgetChartRow[]>(() => {
    if (period === 'ytd') {
      const elapsed = thisFySeries.filter((row) => row.month <= currentMonthStr);
      return elapsed.length > 0 ? elapsed : thisFySeries.slice(0, 1);
    }
    if (period === 'this_fy') {
      return thisFySeries;
    }
    if (period === 'prev_fy') {
      return prevFySeries;
    }
    if (period === 'last_12m') {
      const byMonth = new Map<string, MonthlyBudgetChartRow>();
      for (const row of [...prevFySeries, ...thisFySeries]) {
        byMonth.set(row.month, row);
      }
      const elapsedCombined = [...byMonth.values()]
        .filter((row) => row.month <= currentMonthStr)
        .sort((a, b) => a.month.localeCompare(b.month));
      return elapsedCombined.slice(-12);
    }
    if (period.startsWith('fy:')) {
      const yr = Number(period.slice(3));
      return seriesByYear?.[yr] ?? buildEmptyYearSeries(yr);
    }
    return thisFySeries;
  }, [currentMonthStr, period, prevFySeries, seriesByYear, thisFySeries]);

  const elapsedData = useMemo(() => {
    if (period === 'this_fy') {
      return activeSeries.filter((row) => row.month <= currentMonthStr);
    }
    return activeSeries;
  }, [activeSeries, currentMonthStr, period]);

  // Prepare chartData to keep all 12 months for X-Axis, but set future values to undefined
  // in 'this_fy' mode so Recharts does not draw lines or bars for months that haven't occurred.
  const chartData = useMemo(() => {
    return activeSeries.map((row) => {
      const isFuture = period === 'this_fy' && row.month > currentMonthStr;
      const profit = row.revenue - row.expenses;
      const profitMargin = row.revenue > 0 ? Math.round((profit / row.revenue) * 1000) / 10 : 0;
      return {
        ...row,
        revenue: isFuture ? undefined : row.revenue,
        invoiced: isFuture ? undefined : row.invoiced,
        expenses: isFuture ? undefined : row.expenses,
        ar: isFuture ? undefined : row.ar,
        profit: isFuture ? undefined : profit,
        profitMargin: isFuture ? undefined : profitMargin,
      };
    });
  }, [activeSeries, currentMonthStr, period]);

  const compactData = useMemo(() => {
    return elapsedData.slice(-6).map((row) => {
      const profit = row.revenue - row.expenses;
      return {
        ...row,
        profit,
        profitMargin: row.revenue > 0 ? Math.round((profit / row.revenue) * 1000) / 10 : 0,
      };
    });
  }, [elapsedData]);

  const compactTotals = useMemo(() => {
    const sums = compactData.reduce(
      (acc, row) => ({
        revenue: acc.revenue + row.revenue,
        invoiced: acc.invoiced + row.invoiced,
        expenses: acc.expenses + row.expenses,
      }),
      { revenue: 0, invoiced: 0, expenses: 0 },
    );
    const profit = sums.revenue - sums.expenses;
    return {
      ...sums,
      profit,
      profitMargin: sums.revenue > 0 ? (profit / sums.revenue) * 100 : 0,
    };
  }, [compactData]);

  const compactSubtitleLabel = useMemo(() => {
    const first = compactData[0]?.month;
    const last = compactData[compactData.length - 1]?.month;
    if (!first || !last) return 'Last 6 Months';
    return `Last ${compactData.length} Months (${fmtMonthYear(first, { short: true })} – ${fmtMonthYear(last, { short: true })})`;
  }, [compactData]);

  const subtitleLabel = useMemo(() => {
    const firstMonth = activeSeries[0]?.month;
    const lastMonth = activeSeries[activeSeries.length - 1]?.month;
    const rangeText =
      firstMonth && lastMonth
        ? firstMonth === lastMonth
          ? fmtMonthYear(firstMonth, { short: true })
          : `${fmtMonthYear(firstMonth, { short: true })} – ${fmtMonthYear(lastMonth, { short: true })}`
        : '';

    if (period === 'ytd') {
      return rangeText ? `Year to Date (${rangeText})` : 'Year to Date';
    }
    if (period === 'this_fy') {
      return rangeText ? `This Fiscal Year (${rangeText})` : 'This Fiscal Year';
    }
    if (period === 'prev_fy') {
      return rangeText ? `Previous Fiscal Year (${rangeText})` : 'Previous Fiscal Year';
    }
    if (period === 'last_12m') {
      return rangeText ? `Last 12 Months (${rangeText})` : 'Last 12 Months';
    }
    if (period.startsWith('fy:')) {
      const yr = Number(period.slice(3));
      return rangeText ? `FY ${yr} (${rangeText})` : `FY ${yr}`;
    }
    return 'This Fiscal Year';
  }, [activeSeries, period]);

  const emptyMessage = useMemo(() => {
    if (period === 'ytd') {
      return 'No revenue, cash receipt, or expense data year to date.';
    }
    if (period === 'prev_fy') {
      return 'No revenue, cash receipt, or expense data for the previous fiscal year.';
    }
    if (period === 'last_12m') {
      return 'No revenue, cash receipt, or expense data for the last 12 months.';
    }
    if (period.startsWith('fy:')) {
      const yr = Number(period.slice(3));
      return `No revenue, cash receipt, or expense data for FY ${yr}.`;
    }
    return 'No revenue, cash receipt, or expense data for this fiscal year.';
  }, [period]);

  const totals = useMemo(() => {
    const sums = elapsedData.reduce(
      (acc, row) => ({
        revenue: acc.revenue + row.revenue,
        invoiced: acc.invoiced + row.invoiced,
        expenses: acc.expenses + row.expenses,
      }),
      { revenue: 0, invoiced: 0, expenses: 0 },
    );
    const profit = sums.revenue - sums.expenses;
    const profitMargin = sums.revenue > 0 ? (profit / sums.revenue) * 100 : 0;
    return { ...sums, profit, profitMargin };
  }, [elapsedData]);

  const averages = useMemo(() => {
    const n = elapsedData.length || 1;
    const revenue = elapsedData.reduce((sum, row) => sum + row.revenue, 0) / n;
    const invoiced = elapsedData.reduce((sum, row) => sum + row.invoiced, 0) / n;
    const expenses = elapsedData.reduce((sum, row) => sum + row.expenses, 0) / n;
    return {
      revenue,
      invoiced,
      expenses,
      profit: revenue - expenses,
    };
  }, [elapsedData]);

  // Show a subtle zero reference line when Net Profit dips negative in Line or Both views
  const hasNegativeProfit = useMemo(
    () => chartData.some((row) => (row.profit ?? 0) < 0),
    [chartData],
  );

  // In 'both' mode, Expenses is plotted as a crisp trend line, so omit the duplicate Expenses bar
  const visibleBarSeries = useMemo(
    () =>
      chartType === 'both' ? BAR_SERIES.filter((item) => item.key !== 'expenses') : BAR_SERIES,
    [chartType],
  );

  // AR is a running balance, not a flow — the meaningful summary figure is the
  // latest elapsed month's balance, not a sum or average across months.
  const currentAR = elapsedData.length > 0 ? elapsedData[elapsedData.length - 1].ar : 0;

  const hasData = chartData.some(
    (row) =>
      (row.revenue ?? 0) > 0 ||
      (row.invoiced ?? 0) > 0 ||
      (row.expenses ?? 0) > 0 ||
      (row.ar ?? 0) > 0,
  );

  return (
    <Card className="rounded-xl border border-border bg-card shadow-none">
      <CardHeader className="border-b border-border/50 pb-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div>
            <CardTitle className="text-sm font-semibold text-card-foreground">
              Revenue, Cash Receipts &amp; Expenses
            </CardTitle>
            <p className="text-xs text-muted-foreground mt-0.5">
              {isCompact ? compactSubtitleLabel : subtitleLabel}
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {/* Zoho-style Period & Historical FY Selector */}
            <Select value={period} onValueChange={handlePeriodChange}>
              <SelectTrigger
                size="sm"
                aria-label="Select time period"
                className="h-7 w-auto min-w-[155px] gap-1.5 rounded-lg border-border/50 bg-muted/50 px-2.5 py-1 text-xs font-medium text-foreground shadow-none"
              >
                <SelectValue placeholder="This Fiscal Year" />
              </SelectTrigger>
              <SelectContent align="end" className="rounded-lg">
                <SelectItem value="ytd" className="text-xs">
                  Year to Date
                </SelectItem>
                <SelectItem value="this_fy" className="text-xs">
                  This Fiscal Year
                </SelectItem>
                {prevFyHasData && (
                  <SelectItem value="prev_fy" className="text-xs">
                    Previous Fiscal Year
                  </SelectItem>
                )}
                <SelectItem value="last_12m" className="text-xs">
                  Last 12 Months
                </SelectItem>
                {historicalYears.length > 0 && (
                  <>
                    <SelectSeparator />
                    <SelectGroup>
                      <SelectLabel className="text-[10px] uppercase tracking-wider">
                        Past Financial Years
                      </SelectLabel>
                      {historicalYears.map((y) => (
                        <SelectItem key={y} value={`fy:${y}`} className="text-xs">
                          {`FY ${y} (Mar ${y} – Feb ${y + 1})`}
                        </SelectItem>
                      ))}
                    </SelectGroup>
                  </>
                )}
              </SelectContent>
            </Select>

            {/* Interactive Chart Type Toggles */}
            {!isCompact && (
              <div className="flex flex-wrap items-center gap-1 bg-muted/50 p-0.5 rounded-lg border border-border/50 text-[10px] font-medium text-muted-foreground select-none">
                <button
                  type="button"
                  aria-pressed={chartType === 'line'}
                  onClick={() => handleChartTypeChange('line')}
                  className={`px-3 py-1 rounded-md transition-all cursor-pointer ${
                    chartType === 'line'
                      ? 'bg-background text-foreground shadow-xs font-semibold'
                      : 'hover:text-foreground'
                  }`}
                >
                  Line
                </button>
                <button
                  type="button"
                  aria-pressed={chartType === 'bar'}
                  onClick={() => handleChartTypeChange('bar')}
                  className={`px-3 py-1 rounded-md transition-all cursor-pointer ${
                    chartType === 'bar'
                      ? 'bg-background text-foreground shadow-xs font-semibold'
                      : 'hover:text-foreground'
                  }`}
                >
                  Bar
                </button>
                <button
                  type="button"
                  aria-pressed={chartType === 'both'}
                  onClick={() => handleChartTypeChange('both')}
                  className={`px-3 py-1 rounded-md transition-all cursor-pointer ${
                    chartType === 'both'
                      ? 'bg-background text-foreground shadow-xs font-semibold'
                      : 'hover:text-foreground'
                  }`}
                >
                  Both
                </button>
              </div>
            )}
          </div>
        </div>
      </CardHeader>

      <CardContent className="pt-5">
        {!hasData ? (
          <div className="flex h-64 items-center justify-center text-xs text-muted-foreground/50">
            {emptyMessage}
          </div>
        ) : (
          <>
            <div className="grid gap-3 xl:grid-cols-[minmax(0,1fr)_150px]">
              <div className="min-w-0 overflow-x-auto hide-scrollbar rounded-md border border-border bg-muted/20 p-3 sm:p-4">
                <div className={isCompact ? 'w-full' : 'min-w-[560px]'}>
                  <ChartContainer
                    config={chartConfig}
                    className={
                      isCompact ? 'aspect-auto h-[230px] w-full' : 'aspect-auto h-[250px] w-full'
                    }
                  >
                    <ComposedChart
                      data={isCompact ? compactData : chartData}
                      barGap={0}
                      barCategoryGap="25%"
                      margin={{ top: 12, right: 12, left: 0, bottom: 0 }}
                    >
                      <CartesianGrid
                        strokeDasharray="2 4"
                        stroke="var(--border)"
                        opacity={0.6}
                        vertical={false}
                      />
                      <XAxis
                        dataKey="month"
                        tickFormatter={formatXAxisTick}
                        tick={{ fill: 'var(--muted-foreground)', fontSize: 11 }}
                        axisLine={false}
                        tickLine={false}
                        tickMargin={8}
                      />
                      <YAxis
                        yAxisId="left"
                        tickFormatter={(value) => formatYAxis(Number(value))}
                        tick={{ fill: 'var(--muted-foreground)', fontSize: 11 }}
                        axisLine={false}
                        tickLine={false}
                        width={46}
                      />
                      {!isCompact && (chartType === 'line' || chartType === 'both') && (
                        <YAxis
                          yAxisId="right"
                          orientation="right"
                          tickFormatter={(value) => `${Math.round(Number(value))}%`}
                          tick={{ fill: 'var(--muted-foreground)', fontSize: 11 }}
                          axisLine={false}
                          tickLine={false}
                          width={40}
                        />
                      )}
                      {!isCompact && chartType !== 'bar' && hasNegativeProfit && (
                        <ReferenceLine
                          yAxisId="left"
                          y={0}
                          stroke="var(--border)"
                          strokeDasharray="3 3"
                        />
                      )}
                      <ChartTooltip
                        payloadUniqBy={(item) => item.dataKey}
                        cursor={
                          isCompact || chartType === 'bar'
                            ? { fill: 'var(--muted)', opacity: 0.35 }
                            : {
                                stroke: 'var(--border)',
                                strokeWidth: 1,
                                strokeDasharray: '2 2',
                                opacity: 0.8,
                              }
                        }
                        content={
                          <ChartTooltipContent
                            className="min-w-40 border-border bg-card px-3 py-2.5"
                            labelClassName="mb-2 border-b border-border pb-1.5 text-muted-foreground"
                            labelFormatter={(value) => fmtMonthYear(value as string)}
                            formatter={(value, name, item) => (
                              <>
                                <span
                                  className="inline-block size-2.5 shrink-0 rounded-sm"
                                  style={{ background: item.color }}
                                />
                                <div className="flex flex-1 items-center justify-between gap-4 leading-none">
                                  <span className="text-muted-foreground">{name}</span>
                                  <span className="font-semibold tabular-nums text-foreground">
                                    {item.dataKey === 'profitMargin'
                                      ? `${Number(value).toFixed(1)}%`
                                      : formatZAR(Number(value))}
                                  </span>
                                </div>
                              </>
                            )}
                          />
                        }
                      />

                      {/* Column Bars */}
                      {(isCompact
                        ? COMPACT_BAR_SERIES
                        : chartType === 'bar' || chartType === 'both'
                          ? visibleBarSeries
                          : []
                      ).map((item) => (
                        <Bar
                          key={`bar-${item.key}`}
                          yAxisId="left"
                          dataKey={item.key}
                          name={item.label}
                          fill={item.color}
                          radius={[3, 3, 0, 0]}
                          maxBarSize={18}
                        />
                      ))}

                      {/* Trend Lines: Net Profit, Expenses & Profit Margin % */}
                      {!isCompact &&
                        (chartType === 'line' || chartType === 'both') &&
                        LINE_SERIES.map((item) => {
                          const isBoth = chartType === 'both';
                          const lineOpacity = isBoth ? (item.dashed ? 0.45 : 0.6) : 1;
                          return (
                            <Line
                              key={`line-${item.key}`}
                              yAxisId={item.yAxisId}
                              type="monotone"
                              dataKey={item.key}
                              name={item.label}
                              stroke={item.color}
                              strokeWidth={isBoth ? (item.dashed ? 1.5 : 2) : item.dashed ? 2 : 2.5}
                              strokeDasharray={item.dashed ? '4 4' : undefined}
                              strokeOpacity={lineOpacity}
                              dot={{
                                r: item.dashed ? 3 : 4,
                                strokeWidth: isBoth ? 1.75 : 2,
                                strokeOpacity: lineOpacity,
                                fill: 'hsl(var(--background))',
                                stroke: item.color,
                              }}
                              activeDot={{ r: 6, strokeOpacity: 1 }}
                            />
                          );
                        })}
                      <ChartLegend
                        content={
                          <ChartLegendContent className="flex-wrap gap-y-1 text-[10px] sm:text-xs" />
                        }
                      />
                    </ComposedChart>
                  </ChartContainer>
                </div>
              </div>

              <div className="hidden xl:flex flex-col justify-center gap-3.5 text-right">
                <div>
                  <p className="text-xs font-medium text-[color:var(--chart-1)]">Total Revenue</p>
                  <p className="mt-0.5 text-lg font-semibold tabular-nums text-foreground">
                    {formatZAR(totals.invoiced)}
                  </p>
                  <p className="text-[10px] text-muted-foreground/80">
                    Avg: {formatZAR(averages.invoiced)}/mo
                  </p>
                </div>
                <div>
                  <p className="text-xs font-medium text-[color:oklch(0.72_0.16_150)]">
                    Total Cash Receipts
                  </p>
                  <p className="mt-0.5 text-lg font-semibold tabular-nums text-foreground">
                    {formatZAR(totals.revenue)}
                  </p>
                  <p className="text-[10px] text-muted-foreground/80">
                    Avg: {formatZAR(averages.revenue)}/mo
                  </p>
                </div>
                <div>
                  <p className="text-xs font-medium text-[color:oklch(0.696_0.17_162.48)]">
                    Net Cash
                  </p>
                  <p
                    className={`mt-0.5 text-lg font-semibold tabular-nums ${
                      totals.profit < 0 ? 'text-[color:var(--chart-expense)]' : 'text-foreground'
                    }`}
                  >
                    {formatZAR(totals.profit)}
                  </p>
                  <p className="text-[10px] text-muted-foreground/80">
                    Cash margin: {totals.profitMargin.toFixed(1)}%
                  </p>
                </div>
                <div>
                  <p className="text-xs font-medium text-[color:oklch(0.62_0.19_293)]">
                    Accounts Receivable
                  </p>
                  <p className="mt-0.5 text-lg font-semibold tabular-nums text-foreground">
                    {formatZAR(currentAR)}
                  </p>
                  <p className="text-[10px] text-muted-foreground/80">
                    As of {fmtMonthYear(elapsedData[elapsedData.length - 1]?.month)}
                  </p>
                </div>
                <div>
                  <p className="text-xs font-medium text-[color:var(--chart-expense)]">
                    Total Expenses
                  </p>
                  <p className="mt-0.5 text-lg font-semibold tabular-nums text-foreground">
                    {formatZAR(totals.expenses)}
                  </p>
                  <p className="text-[10px] text-muted-foreground/80">
                    Avg: {formatZAR(averages.expenses)}/mo
                  </p>
                </div>
              </div>
            </div>

            <div className="mt-3 grid grid-cols-2 gap-2.5 xl:hidden">
              {[
                {
                  label: 'Revenue',
                  value: (isCompact ? compactTotals : totals).invoiced,
                  className: 'text-[color:var(--chart-1)]',
                },
                {
                  label: 'Cash receipts',
                  value: (isCompact ? compactTotals : totals).revenue,
                  className: 'text-[color:oklch(0.72_0.16_150)]',
                },
                {
                  label: 'Net cash',
                  value: (isCompact ? compactTotals : totals).profit,
                  className:
                    (isCompact ? compactTotals : totals).profit < 0
                      ? 'text-[color:var(--chart-expense)]'
                      : 'text-foreground',
                },
                {
                  label: 'Expenses',
                  value: (isCompact ? compactTotals : totals).expenses,
                  className: 'text-[color:var(--chart-expense)]',
                },
              ].map((item) => (
                <div
                  key={item.label}
                  className="rounded-lg border border-border/60 bg-muted/20 px-3 py-2"
                >
                  <p className="text-[10px] uppercase tracking-wide text-muted-foreground">
                    {item.label}
                  </p>
                  <p className={`mt-0.5 text-sm font-semibold tabular-nums ${item.className}`}>
                    {formatZAR(item.value)}
                  </p>
                </div>
              ))}
            </div>
          </>
        )}

        <p className="mt-5 text-xs text-muted-foreground">
          Revenue is client-facing invoice totals. Cash Receipts is payments received. Accounts
          Receivable is the cumulative outstanding balance owed on open invoices as of each
          month-end. Expenses are recorded expenses. Net Cash is Cash Receipts minus Expenses, and
          Cash Margin is the percentage of Cash Receipts retained as Net Cash.
        </p>
      </CardContent>
    </Card>
  );
}
