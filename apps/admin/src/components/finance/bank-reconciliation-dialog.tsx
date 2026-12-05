'use client';

import * as React from 'react';
import Link from 'next/link';
import { toast } from 'sonner';
import { AlertTriangle, CheckCircle2, Loader2, Plus, Save, Trash2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { Field, FieldLabel } from '@/components/ui/field';
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectLabel,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import {
  finalizeBankReconciliation,
  getBankBookBalanceForDate,
  saveBankReconciliationDraft,
} from '@/actions/finance/banking';
import { fmtMonthYear, formatZAR } from '@/lib/format';
import type { BankAccountCode, BankReconciliationAllocationLine } from '@pmg/db';

export interface AllocationAccountOption {
  id: string;
  code: string;
  name: string;
  type: string;
}

export interface ReconciliationDialogRecord {
  id?: string;
  period: string;
  accountCode: string;
  statementDate: string;
  statementBalance: number;
  bookBalance: number;
  variance: number;
  status: string;
  draftAllocations?: BankReconciliationAllocationLine[];
  notes: string | null;
}

interface BankReconciliationDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  initialRecord?: ReconciliationDialogRecord | null;
  overviewBalances: Record<BankAccountCode, number>;
  allocationAccounts: AllocationAccountOption[];
  today: string;
  onCompleted: () => void;
}

function createLineId() {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `alloc-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

type BookLookupState = {
  accountCode: BankAccountCode;
  statementDate: string;
  balance: number | null;
  status: 'loading' | 'ready' | 'error';
  error?: string;
};

export function BankReconciliationDialog({
  open,
  onOpenChange,
  initialRecord,
  overviewBalances: _overviewBalances,
  allocationAccounts,
  today,
  onCompleted,
}: BankReconciliationDialogProps) {
  const [isPending, startTransition] = React.useTransition();
  const [recAccount, setRecAccount] = React.useState<BankAccountCode>('1010');
  const [recPeriod, setRecPeriod] = React.useState(today.slice(0, 7));
  const [recDate, setRecDate] = React.useState(today);
  const [recStatementBal, setRecStatementBal] = React.useState('');
  const [recNotes, setRecNotes] = React.useState('');
  const [allocations, setAllocations] = React.useState<BankReconciliationAllocationLine[]>([]);
  const [lookupRetryTick, setLookupRetryTick] = React.useState(0);
  const [bookLookup, setBookLookup] = React.useState<BookLookupState>({
    accountCode: '1010',
    statementDate: today,
    balance: null,
    status: 'loading',
  });

  const prevOpenRef = React.useRef(false);
  const prevRecordRef = React.useRef<ReconciliationDialogRecord | null | undefined>(undefined);
  const sessionIdRef = React.useRef(0);
  const fetchSeqRef = React.useRef(0);

  // Sync dialog fields ONLY when opened or when switching initialRecord (ignore parent overviewBalances re-renders)
  React.useEffect(() => {
    if (!open) {
      prevOpenRef.current = false;
      return;
    }

    const didJustOpen = !prevOpenRef.current;
    const didChangeRecord = prevRecordRef.current !== initialRecord;
    prevOpenRef.current = true;
    prevRecordRef.current = initialRecord;

    if (!didJustOpen && !didChangeRecord) {
      return;
    }

    sessionIdRef.current += 1;

    if (initialRecord) {
      const code = (
        ['1010', '1020', '1030'].includes(initialRecord.accountCode)
          ? initialRecord.accountCode
          : '1010'
      ) as BankAccountCode;
      setRecAccount(code);
      setRecPeriod(initialRecord.period);
      setRecDate(initialRecord.statementDate);
      setRecStatementBal(initialRecord.statementBalance.toFixed(2));
      setRecNotes(initialRecord.notes ?? '');
      setAllocations(
        Array.isArray(initialRecord.draftAllocations)
          ? initialRecord.draftAllocations.map((l) => ({ ...l }))
          : [],
      );
      setBookLookup({
        accountCode: code,
        statementDate: initialRecord.statementDate,
        balance: null,
        status: 'loading',
      });
    } else {
      setRecAccount('1010');
      setRecPeriod(today.slice(0, 7));
      setRecDate(today);
      setRecStatementBal('');
      setRecNotes('');
      setAllocations([]);
      setBookLookup({
        accountCode: '1010',
        statementDate: today,
        balance: null,
        status: 'loading',
      });
    }
  }, [open, initialRecord, today]);

  // Fetch accurate GL book balance as of recDate whenever account, date, or retry changes
  React.useEffect(() => {
    if (!open) return;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(recDate)) {
      setBookLookup({
        accountCode: recAccount,
        statementDate: recDate,
        balance: null,
        status: 'error',
        error: 'Select a valid statement date.',
      });
      return;
    }

    const seq = ++fetchSeqRef.current;
    setBookLookup({
      accountCode: recAccount,
      statementDate: recDate,
      balance: null,
      status: 'loading',
    });

    void getBankBookBalanceForDate(recAccount, recDate)
      .then((res) => {
        if (seq !== fetchSeqRef.current) return;
        if (typeof res.bookBalance === 'number') {
          setBookLookup({
            accountCode: recAccount,
            statementDate: recDate,
            balance: res.bookBalance,
            status: 'ready',
          });
        } else {
          setBookLookup({
            accountCode: recAccount,
            statementDate: recDate,
            balance: null,
            status: 'error',
            error: res.error ?? 'Failed to load GL book balance.',
          });
        }
      })
      .catch((err) => {
        if (seq !== fetchSeqRef.current) return;
        setBookLookup({
          accountCode: recAccount,
          statementDate: recDate,
          balance: null,
          status: 'error',
          error: err instanceof Error ? err.message : 'Failed to load GL book balance.',
        });
      });
  }, [open, recAccount, recDate, lookupRetryTick]);

  const loadingBook = bookLookup.status === 'loading';
  const hasFreshBookBalance =
    bookLookup.status === 'ready' &&
    bookLookup.balance !== null &&
    bookLookup.accountCode === recAccount &&
    bookLookup.statementDate === recDate;
  const bookBalance = hasFreshBookBalance ? bookLookup.balance : null;
  const periodMatchesDate = /^\d{4}-\d{2}-\d{2}$/.test(recDate)
    ? recPeriod === recDate.slice(0, 7)
    : true;

  const parsedStatement = recStatementBal.trim() === '' ? null : Number.parseFloat(recStatementBal);
  const hasValidStatement = parsedStatement !== null && Number.isFinite(parsedStatement);

  const totalVarianceCents =
    hasValidStatement && bookBalance !== null
      ? Math.round(parsedStatement * 100) - Math.round(bookBalance * 100)
      : null;
  const allocatedNetCents = allocations.reduce((sum, line) => {
    const lineCents = Number.isFinite(line.amount) ? Math.round(line.amount * 100) : 0;
    return sum + (line.direction === 'inflow' ? lineCents : -lineCents);
  }, 0);
  const remainingVarianceCents =
    totalVarianceCents !== null ? totalVarianceCents - allocatedNetCents : null;

  const totalVariance = totalVarianceCents !== null ? totalVarianceCents / 100 : null;
  const allocatedNet = allocatedNetCents / 100;
  const remainingVariance = remainingVarianceCents !== null ? remainingVarianceCents / 100 : null;
  const isBalanced = remainingVarianceCents !== null && Math.abs(remainingVarianceCents) < 1;

  // Group allocation accounts clearly: Balance Sheet vs P&L Expenses vs P&L Income
  const balanceSheetCodes = React.useMemo(
    () => new Set(['1250', '3010', '3020', '1010', '1020', '1030']),
    [],
  );
  const balanceSheetAccounts = React.useMemo(
    () => allocationAccounts.filter((a) => balanceSheetCodes.has(a.code) && a.code !== recAccount),
    [allocationAccounts, balanceSheetCodes, recAccount],
  );
  const expenseAccounts = React.useMemo(
    () => allocationAccounts.filter((a) => a.type === 'expense'),
    [allocationAccounts],
  );
  const incomeAccounts = React.useMemo(
    () =>
      allocationAccounts.filter(
        (a) => a.code === '4030' || (a.type === 'revenue' && !balanceSheetCodes.has(a.code)),
      ),
    [allocationAccounts, balanceSheetCodes],
  );

  const accountByCode = React.useMemo(
    () => new Map(allocationAccounts.map((a) => [a.code, a])),
    [allocationAccounts],
  );

  // Live Balance Sheet vs P&L impact preview
  const { balanceSheetImpact, expenseImpact, incomeImpact, largeBankChargeAmount } =
    React.useMemo(() => {
      let bs = 0;
      let exp = 0;
      let inc = 0;
      let max5110 = 0;

      for (const line of allocations) {
        const amt = Number.isFinite(line.amount) ? Math.max(0, line.amount) : 0;
        const acct = accountByCode.get(line.accountCode);
        if (line.accountCode === '5110' && line.direction === 'outflow' && amt > max5110) {
          max5110 = amt;
        }
        if (acct?.type === 'expense') {
          exp += line.direction === 'outflow' ? amt : -amt;
        } else if (acct?.type === 'revenue') {
          inc += line.direction === 'inflow' ? amt : -amt;
        } else {
          bs += amt;
        }
      }
      return {
        balanceSheetImpact: bs,
        expenseImpact: exp,
        incomeImpact: inc,
        largeBankChargeAmount: max5110,
      };
    }, [allocations, accountByCode]);

  function pickDefaultContra(direction: 'outflow' | 'inflow'): string {
    if (direction === 'outflow') {
      if (accountByCode.has('1250')) return '1250';
      if (accountByCode.has('3010')) return '3010';
      return balanceSheetAccounts[0]?.code ?? allocationAccounts[0]?.code ?? '1250';
    }
    if (accountByCode.has('3010')) return '3010';
    if (accountByCode.has('4030')) return '4030';
    return balanceSheetAccounts[0]?.code ?? allocationAccounts[0]?.code ?? '3010';
  }

  function handleAccountChange(nextAccount: BankAccountCode) {
    setRecAccount(nextAccount);
    setAllocations((prev) =>
      prev.map((line) => (line.accountCode === nextAccount ? { ...line, accountCode: '' } : line)),
    );
  }

  function handleAddLine() {
    const rem = remainingVariance ?? 0;
    const direction: 'outflow' | 'inflow' = rem > 0 ? 'inflow' : 'outflow';
    const defaultCode = pickDefaultContra(direction);
    const prefillAmount = Math.abs(rem) >= 0.01 ? Number(Math.abs(rem).toFixed(2)) : 0;

    setAllocations((prev) => [
      ...prev,
      {
        id: createLineId(),
        accountCode: defaultCode,
        amount: prefillAmount,
        direction,
        description: '',
      },
    ]);
  }

  function handleUpdateLine(id: string, patch: Partial<BankReconciliationAllocationLine>) {
    setAllocations((prev) => prev.map((line) => (line.id === id ? { ...line, ...patch } : line)));
  }

  function handleUseRemaining(id: string) {
    if (remainingVarianceCents === null) return;
    const target = allocations.find((l) => l.id === id);
    if (!target) return;
    const currentLineSigned =
      (target.direction === 'inflow' ? 1 : -1) *
      Math.round((Number.isFinite(target.amount) ? target.amount : 0) * 100);
    const neededSignedCents = remainingVarianceCents + currentLineSigned;
    const nextDirection: 'outflow' | 'inflow' = neededSignedCents > 0 ? 'inflow' : 'outflow';
    const nextAmount = Number((Math.abs(neededSignedCents) / 100).toFixed(2));
    handleUpdateLine(id, { direction: nextDirection, amount: nextAmount });
  }

  function handleRemoveLine(id: string) {
    setAllocations((prev) => prev.filter((l) => l.id !== id));
  }

  const hasInvalidTarget = allocations.some((l) => !l.accountCode || l.accountCode === recAccount);

  function handleDialogOpenChange(nextOpen: boolean) {
    if (!nextOpen && isPending) return;
    onOpenChange(nextOpen);
  }

  function handleSaveDraft() {
    if (!hasValidStatement || parsedStatement === null) {
      toast.error('Enter the closing balance from your bank statement before saving.');
      return;
    }
    if (!periodMatchesDate) {
      toast.error('Reconciliation period must match the statement date month.');
      return;
    }
    if (hasInvalidTarget) {
      toast.error('Select a valid target account (different from the selected bank account).');
      return;
    }

    const submitSessionId = sessionIdRef.current;

    startTransition(async () => {
      const res = await saveBankReconciliationDraft({
        period: recPeriod,
        accountCode: recAccount,
        statementDate: recDate,
        statementBalance: parsedStatement,
        allocations,
        notes: recNotes,
      });

      if (res.error) {
        toast.error(res.error);
        return;
      }

      toast.success(
        `Saved in-progress reconciliation for ${recAccount} (${fmtMonthYear(recPeriod)}). Resume anytime to finish allocating.`,
      );
      if (sessionIdRef.current === submitSessionId) {
        onOpenChange(false);
      }
      onCompleted();
    });
  }

  function handleFinalizeSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!hasValidStatement || parsedStatement === null) {
      toast.error('Enter the closing balance from your bank statement.');
      return;
    }
    if (loadingBook || !hasFreshBookBalance) {
      toast.error('Wait for the live GL book balance to finish loading before finalizing.');
      return;
    }
    if (!periodMatchesDate) {
      toast.error('Reconciliation period must match the statement date month.');
      return;
    }
    if (hasInvalidTarget) {
      toast.error('Each allocation line must target a different account than the bank account.');
      return;
    }
    if (!isBalanced) {
      toast.error(
        'Amounts do not balance yet. Allocate the remaining variance to zero or save as draft to finish later.',
      );
      return;
    }

    const invalidLine = allocations.find(
      (l) => !Number.isFinite(l.amount) || l.amount <= 0 || !l.description.trim(),
    );
    if (invalidLine) {
      toast.error('Every allocation line must have an amount > 0 and a clear description.');
      return;
    }

    const submitSessionId = sessionIdRef.current;

    startTransition(async () => {
      const res = await finalizeBankReconciliation({
        period: recPeriod,
        accountCode: recAccount,
        statementDate: recDate,
        statementBalance: parsedStatement,
        allocations,
        notes: recNotes,
      });

      if (res.error) {
        toast.error(res.error);
        return;
      }

      const count = res.entryCount ?? 0;
      toast.success(
        count > 0
          ? `${recAccount} reconciled for ${fmtMonthYear(recPeriod)} with ${count} allocation journal entr${count === 1 ? 'y' : 'ies'}.`
          : `${recAccount} reconciled for ${fmtMonthYear(recPeriod)} (R 0.00 variance).`,
      );
      if (sessionIdRef.current === submitSessionId) {
        onOpenChange(false);
      }
      onCompleted();
    });
  }

  const linesValidForFinalize = allocations.every(
    (l) =>
      Boolean(l.accountCode) &&
      l.accountCode !== recAccount &&
      Number.isFinite(l.amount) &&
      l.amount > 0 &&
      l.description.trim().length > 0,
  );
  const canFinalize =
    hasValidStatement &&
    hasFreshBookBalance &&
    periodMatchesDate &&
    isBalanced &&
    linesValidForFinalize &&
    !isPending &&
    !loadingBook;

  return (
    <Dialog open={open} onOpenChange={handleDialogOpenChange}>
      <DialogContent className="w-[calc(100vw-2rem)] max-w-3xl max-h-[90vh] overflow-y-auto">
        <form onSubmit={handleFinalizeSubmit}>
          <DialogHeader>
            <DialogTitle>
              {initialRecord ? 'Resume Bank Reconciliation' : 'Reconcile Bank Account'}
            </DialogTitle>
            <DialogDescription>
              Match your physical bank statement to the General Ledger. If there is a variance,
              split and allocate it across Balance Sheet or expense accounts — or save progress and
              come back later.
            </DialogDescription>
          </DialogHeader>

          <div className="grid gap-4 py-4">
            {/* Statement metadata */}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <Field>
                <FieldLabel htmlFor="rec-account">Bank Account</FieldLabel>
                <Select
                  value={recAccount}
                  onValueChange={(v) => handleAccountChange(v as BankAccountCode)}
                  disabled={isPending}
                >
                  <SelectTrigger id="rec-account">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="1010">1010 · Cheque</SelectItem>
                    <SelectItem value="1020">1020 · Savings</SelectItem>
                    <SelectItem value="1030">1030 · Tax Reserve</SelectItem>
                  </SelectContent>
                </Select>
              </Field>
              <Field>
                <FieldLabel htmlFor="rec-period">Period</FieldLabel>
                <Input
                  id="rec-period"
                  type="month"
                  value={recPeriod}
                  onChange={(e) => setRecPeriod(e.target.value)}
                  disabled={isPending}
                  required
                />
              </Field>
              <Field>
                <FieldLabel htmlFor="rec-date">Statement Date</FieldLabel>
                <Input
                  id="rec-date"
                  type="date"
                  value={recDate}
                  onChange={(e) => {
                    const nextDate = e.target.value;
                    setRecDate(nextDate);
                    if (/^\d{4}-\d{2}-\d{2}$/.test(nextDate)) {
                      setRecPeriod(nextDate.slice(0, 7));
                    }
                  }}
                  disabled={isPending}
                  required
                />
              </Field>
              <Field>
                <FieldLabel htmlFor="rec-balance">Statement Balance (R)</FieldLabel>
                <Input
                  id="rec-balance"
                  type="number"
                  step="0.01"
                  value={recStatementBal}
                  onChange={(e) => setRecStatementBal(e.target.value)}
                  placeholder="0.00"
                  disabled={isPending}
                  required
                />
              </Field>
            </div>

            {!periodMatchesDate && (
              <div
                role="alert"
                className="rounded-md border border-red-500/40 bg-red-500/10 px-3 py-2 text-xs text-red-700 dark:text-red-300"
              >
                Reconciliation period ({recPeriod}) must match statement date month (
                {recDate.slice(0, 7)}).
              </div>
            )}

            {/* Balance & Variance Tracker */}
            <div className="rounded-lg border bg-muted/40 p-3.5 text-xs space-y-2">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <p className="text-muted-foreground">Book Balance ({recDate})</p>
                  <p className="font-semibold tabular-nums text-sm flex items-center gap-1.5">
                    {loadingBook ? (
                      <>
                        <span>Loading…</span>
                        <Loader2 className="h-3 w-3 animate-spin text-muted-foreground" />
                      </>
                    ) : bookBalance !== null ? (
                      formatZAR(bookBalance)
                    ) : (
                      <span className="text-red-600">Unavailable</span>
                    )}
                  </p>
                  {bookLookup.status === 'error' && (
                    <div className="mt-1 flex items-center gap-1.5 text-[11px] text-red-600">
                      <span>{bookLookup.error ?? 'Lookup failed.'}</span>
                      <Button
                        type="button"
                        variant="link"
                        size="sm"
                        disabled={isPending}
                        onClick={() => setLookupRetryTick((n) => n + 1)}
                        className="h-auto p-0 text-[11px]"
                      >
                        Retry
                      </Button>
                    </div>
                  )}
                </div>
                <div>
                  <p className="text-muted-foreground">Statement Balance</p>
                  <p className="font-semibold tabular-nums text-sm">
                    {hasValidStatement && parsedStatement !== null
                      ? formatZAR(parsedStatement)
                      : '—'}
                  </p>
                </div>
                <div>
                  <p className="text-muted-foreground">Total Variance</p>
                  <p className="font-semibold tabular-nums text-sm">
                    {totalVariance !== null ? formatZAR(totalVariance) : '—'}
                  </p>
                </div>
                <div>
                  <p className="text-muted-foreground">Remaining Unallocated</p>
                  <p
                    className={`font-bold tabular-nums text-sm ${
                      remainingVariance === null
                        ? 'text-muted-foreground'
                        : isBalanced
                          ? 'text-emerald-600'
                          : 'text-amber-600'
                    }`}
                  >
                    {remainingVariance !== null
                      ? isBalanced
                        ? 'R 0,00 (Balanced)'
                        : formatZAR(remainingVariance)
                      : '—'}
                  </p>
                </div>
              </div>

              {allocations.length > 0 && totalVariance !== null && (
                <div className="pt-1 border-t flex flex-wrap items-center justify-between gap-2 text-[11px] text-muted-foreground">
                  <span>
                    Allocated across {allocations.length} line(s): {formatZAR(allocatedNet)}
                  </span>
                  <div className="flex items-center gap-3">
                    <span>Balance Sheet (No P&amp;L effect): {formatZAR(balanceSheetImpact)}</span>
                    <span>
                      P&amp;L OpEx / Inc: {formatZAR(expenseImpact)} / {formatZAR(incomeImpact)}
                    </span>
                  </div>
                </div>
              )}
            </div>

            {/* Variance Notification or Ready State */}
            {remainingVariance !== null && !isBalanced && (
              <div
                role="alert"
                className="rounded-lg border border-amber-500/40 bg-amber-500/10 p-3 text-xs text-amber-900 dark:text-amber-200 space-y-1.5"
              >
                <div className="flex items-center gap-1.5 font-semibold">
                  <AlertTriangle className="h-4 w-4 shrink-0 text-amber-600" />
                  <span>
                    Amounts do not balance ({formatZAR(Math.abs(remainingVariance))} remaining)
                  </span>
                </div>
                <p>
                  Allocate the variance below (use <strong>1250 · Director&apos;s Loan</strong> or{' '}
                  <strong>3010 · Owner&apos;s Capital</strong> for owner drawings / cash true-ups so
                  Operating Profit is not distorted), or click{' '}
                  <strong>Save Progress &amp; Resume Later</strong> to log missing{' '}
                  <Link href="/finance/expenses/quick" className="underline font-medium">
                    expenses
                  </Link>{' '}
                  or{' '}
                  <Link href="/billing/payments/add" className="underline font-medium">
                    client payments
                  </Link>{' '}
                  first.
                </p>
              </div>
            )}

            {remainingVariance !== null && isBalanced && (
              <div className="rounded-lg border border-emerald-500/40 bg-emerald-500/10 px-3 py-2 text-xs text-emerald-700 dark:text-emerald-300 flex items-center gap-2 font-medium">
                <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-600" />
                <span>Balanced (R 0,00 remaining variance). Ready to finalize and post.</span>
              </div>
            )}

            {/* Split Allocation Builder */}
            {hasValidStatement &&
              (totalVariance === null ||
                Math.abs(totalVariance) >= 0.01 ||
                allocations.length > 0) && (
                <div className="rounded-lg border p-3.5 space-y-3">
                  <div className="flex items-center justify-between gap-2">
                    <div>
                      <h4 className="text-sm font-semibold">Variance Allocations</h4>
                      <p className="text-xs text-muted-foreground">
                        Split the difference accurately between personal/capital adjustments and
                        real expenses or interest.
                      </p>
                    </div>
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      onClick={handleAddLine}
                      disabled={isPending}
                      className="gap-1 shrink-0"
                    >
                      <Plus className="h-3.5 w-3.5" />
                      Add Allocation Line
                    </Button>
                  </div>

                  {allocations.length === 0 ? (
                    <p className="text-xs text-muted-foreground py-2">
                      No allocation lines added yet. Click <strong>Add Allocation Line</strong> to
                      allocate part or all of the variance.
                    </p>
                  ) : (
                    <div className="space-y-3">
                      {allocations.map((line, idx) => {
                        const isLineTargetInvalid =
                          !line.accountCode || line.accountCode === recAccount;
                        return (
                          <div
                            key={line.id}
                            className={`rounded-md border bg-background p-3 space-y-2.5 ${
                              isLineTargetInvalid ? 'border-red-500/60' : ''
                            }`}
                          >
                            <div className="flex items-center justify-between gap-2">
                              <span className="text-xs font-medium text-muted-foreground">
                                Allocation #{idx + 1}
                              </span>
                              <Button
                                type="button"
                                size="sm"
                                variant="ghost"
                                onClick={() => handleRemoveLine(line.id)}
                                disabled={isPending}
                                aria-label={`Remove allocation ${idx + 1}`}
                                className="h-7 px-2 text-xs text-muted-foreground hover:text-red-600"
                              >
                                <Trash2 className="h-3.5 w-3.5" />
                              </Button>
                            </div>

                            <div className="grid grid-cols-1 sm:grid-cols-12 gap-2.5">
                              <div className="sm:col-span-5">
                                <Field>
                                  <FieldLabel htmlFor={`alloc-acct-${line.id}`}>
                                    Target Account
                                  </FieldLabel>
                                  <Select
                                    value={line.accountCode}
                                    onValueChange={(v) =>
                                      handleUpdateLine(line.id, { accountCode: v })
                                    }
                                    disabled={isPending}
                                  >
                                    <SelectTrigger id={`alloc-acct-${line.id}`}>
                                      <SelectValue placeholder="Select target account" />
                                    </SelectTrigger>
                                    <SelectContent>
                                      {balanceSheetAccounts.length > 0 && (
                                        <SelectGroup>
                                          <SelectLabel>
                                            Balance Sheet (No P&amp;L Impact)
                                          </SelectLabel>
                                          {balanceSheetAccounts.map((a) => (
                                            <SelectItem key={a.id} value={a.code}>
                                              {a.code} · {a.name}
                                            </SelectItem>
                                          ))}
                                        </SelectGroup>
                                      )}
                                      {expenseAccounts.length > 0 && (
                                        <SelectGroup>
                                          <SelectLabel>
                                            P&amp;L Operating Expenses (Reduces Profit)
                                          </SelectLabel>
                                          {expenseAccounts.map((a) => (
                                            <SelectItem key={a.id} value={a.code}>
                                              {a.code} · {a.name}
                                            </SelectItem>
                                          ))}
                                        </SelectGroup>
                                      )}
                                      {incomeAccounts.length > 0 && (
                                        <SelectGroup>
                                          <SelectLabel>P&amp;L Income</SelectLabel>
                                          {incomeAccounts.map((a) => (
                                            <SelectItem key={a.id} value={a.code}>
                                              {a.code} · {a.name}
                                            </SelectItem>
                                          ))}
                                        </SelectGroup>
                                      )}
                                    </SelectContent>
                                  </Select>
                                  {isLineTargetInvalid && (
                                    <p className="mt-1 text-[11px] text-red-600">
                                      Choose a different account than {recAccount}.
                                    </p>
                                  )}
                                </Field>
                              </div>

                              <div className="sm:col-span-3">
                                <Field>
                                  <FieldLabel htmlFor={`alloc-dir-${line.id}`}>
                                    Direction
                                  </FieldLabel>
                                  <Select
                                    value={line.direction}
                                    onValueChange={(v) =>
                                      handleUpdateLine(line.id, {
                                        direction: v as 'outflow' | 'inflow',
                                      })
                                    }
                                    disabled={isPending}
                                  >
                                    <SelectTrigger id={`alloc-dir-${line.id}`}>
                                      <SelectValue />
                                    </SelectTrigger>
                                    <SelectContent>
                                      <SelectItem value="outflow">Outflow (− Bank)</SelectItem>
                                      <SelectItem value="inflow">Inflow (+ Bank)</SelectItem>
                                    </SelectContent>
                                  </Select>
                                </Field>
                              </div>

                              <div className="sm:col-span-4">
                                <Field>
                                  <div className="flex items-center justify-between gap-1">
                                    <FieldLabel htmlFor={`alloc-amt-${line.id}`}>
                                      Amount (R)
                                    </FieldLabel>
                                    {remainingVariance !== null &&
                                      Math.abs(remainingVariance) >= 0.01 && (
                                        <Button
                                          type="button"
                                          variant="link"
                                          size="sm"
                                          disabled={isPending}
                                          onClick={() => handleUseRemaining(line.id)}
                                          className="h-auto p-0 text-[11px] font-medium"
                                        >
                                          Use remaining
                                        </Button>
                                      )}
                                  </div>
                                  <Input
                                    id={`alloc-amt-${line.id}`}
                                    type="number"
                                    step="0.01"
                                    min="0"
                                    value={line.amount === 0 ? '' : String(line.amount)}
                                    onChange={(e) =>
                                      handleUpdateLine(line.id, {
                                        amount:
                                          e.target.value.trim() === ''
                                            ? 0
                                            : Number.parseFloat(e.target.value) || 0,
                                      })
                                    }
                                    placeholder="0.00"
                                    disabled={isPending}
                                  />
                                </Field>
                              </div>
                            </div>

                            <Field>
                              <FieldLabel htmlFor={`alloc-desc-${line.id}`}>Description</FieldLabel>
                              <Input
                                id={`alloc-desc-${line.id}`}
                                value={line.description}
                                onChange={(e) =>
                                  handleUpdateLine(line.id, { description: e.target.value })
                                }
                                placeholder="e.g. Owner personal drawings / Monthly bank fees"
                                disabled={isPending}
                              />
                            </Field>
                          </div>
                        );
                      })}
                    </div>
                  )}

                  {largeBankChargeAmount > 1000 && (
                    <div
                      role="alert"
                      className="rounded-md border border-red-500/40 bg-red-500/10 p-2.5 text-xs text-red-700 dark:text-red-300 flex items-start gap-2"
                    >
                      <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5 text-red-600" />
                      <span>
                        <strong>High Bank Charges warning:</strong> Allocating{' '}
                        {formatZAR(largeBankChargeAmount)} to <strong>5110 · Bank Charges</strong>{' '}
                        directly increases Operating Expenses and lowers Operating Profit. Use{' '}
                        <strong>1250 · Director&apos;s Loan</strong> or{' '}
                        <strong>3010 · Owner&apos;s Capital</strong> instead if this is owner cash
                        or an opening cash difference.
                      </span>
                    </div>
                  )}
                </div>
              )}

            <Field>
              <FieldLabel htmlFor="rec-notes">Notes (optional)</FieldLabel>
              <Textarea
                id="rec-notes"
                rows={2}
                value={recNotes}
                onChange={(e) => setRecNotes(e.target.value)}
                placeholder="e.g. Matched against FNB PDF statement #12"
                disabled={isPending}
              />
            </Field>
          </div>

          <DialogFooter className="grid grid-cols-2 gap-2 pt-4 sm:flex sm:flex-wrap sm:justify-end">
            <Button
              type="button"
              variant="outline"
              disabled={isPending}
              onClick={() => handleDialogOpenChange(false)}
              className="w-full sm:w-auto"
            >
              Cancel
            </Button>
            <Button
              type="button"
              variant="secondary"
              disabled={isPending || !hasValidStatement || !periodMatchesDate || hasInvalidTarget}
              onClick={handleSaveDraft}
              aria-label="Save Progress & Resume Later"
              className="w-full gap-1.5 sm:w-auto"
            >
              <Save className="h-3.5 w-3.5" />
              Save <span className="hidden sm:inline">Progress &amp; Resume Later</span>
              <span className="sm:hidden">draft</span>
            </Button>
            <Button
              type="submit"
              disabled={!canFinalize}
              aria-label="Finalize & Post Reconciliation"
              className="col-span-2 w-full sm:col-auto sm:w-auto"
            >
              {isPending ? (
                'Posting…'
              ) : (
                <>
                  Finalize <span className="hidden sm:inline">&amp; Post Reconciliation</span>
                </>
              )}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
