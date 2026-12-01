'use client';

import * as React from 'react';
import { CheckCircle2, ExternalLink, FileText, Inbox, Paperclip, Trash2 } from 'lucide-react';
import { toast } from 'sonner';
import type { ExpenseDraftRow } from '@pmg/db';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { approveExpenseDraft, rejectExpenseDraft } from '@/actions/expenses/drafts';

interface PendingReceiptsQueueProps {
  drafts: ExpenseDraftRow[];
  divisions: { id: string; name: string }[];
  categories: string[];
  minDate: string;
  todayStr: string;
}

interface DraftRowCardProps {
  draft: ExpenseDraftRow;
  divisions: { id: string; name: string }[];
  categories: string[];
  minDate: string;
  todayStr: string;
  onResolved: (id: string) => void;
}

function DraftRowCard({
  draft,
  divisions,
  categories,
  minDate,
  todayStr,
  onResolved,
}: DraftRowCardProps) {
  const [isPending, startTransition] = React.useTransition();
  const [amount, setAmount] = React.useState(draft.amount ?? '');
  const [category, setCategory] = React.useState(draft.category || categories[0] || '');
  const [divisionId, setDivisionId] = React.useState(draft.divisionId || divisions[0]?.id || '');
  const [date, setDate] = React.useState(draft.date || todayStr);
  const [description, setDescription] = React.useState(draft.description ?? '');

  const isImageReceipt =
    !!draft.receiptUrl &&
    !!draft.receiptFileName &&
    /\.(png|jpe?g|webp)$/i.test(draft.receiptFileName);

  const handleApprove = (e: React.FormEvent) => {
    e.preventDefault();
    const numeric = Number(amount);
    if (!Number.isFinite(numeric) || numeric <= 0) {
      toast.error('Enter a valid amount greater than R0 to approve and post.');
      return;
    }
    if (!divisionId) {
      toast.error('Select a division.');
      return;
    }
    if (!category) {
      toast.error('Select a category.');
      return;
    }

    const fd = new FormData();
    fd.set('date', date);
    fd.set('divisionId', divisionId);
    fd.set('category', category);
    fd.set('amount', numeric.toFixed(2));
    if (description.trim()) fd.set('description', description.trim());

    startTransition(async () => {
      const res = await approveExpenseDraft(draft.id, fd);
      if (res.error) {
        toast.error(res.error);
      } else {
        toast.success(
          `Approved R ${numeric.toFixed(2)} (${category}) — receipt attached & posted to GL.`,
        );
        onResolved(draft.id);
      }
    });
  };

  const handleReject = () => {
    startTransition(async () => {
      const res = await rejectExpenseDraft(draft.id);
      if (res.error) {
        toast.error(res.error);
      } else {
        toast.success('Pending receipt discarded.');
        onResolved(draft.id);
      }
    });
  };

  return (
    <form
      onSubmit={handleApprove}
      className="rounded-xl border border-border bg-background p-4 flex flex-col gap-3"
    >
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 pb-2 border-b border-border/60">
        <div className="flex items-center gap-3 min-w-0">
          {draft.receiptUrl ? (
            <a
              href={draft.receiptUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="group relative flex h-12 w-12 shrink-0 items-center justify-center rounded-lg border bg-muted/40 overflow-hidden hover:border-primary/60 transition-colors"
              title="Open full receipt"
            >
              {isImageReceipt ? (
                <img
                  src={draft.receiptUrl}
                  alt={draft.receiptFileName || 'Snapped receipt'}
                  className="h-full w-full object-cover"
                />
              ) : (
                <FileText className="h-5 w-5 text-muted-foreground group-hover:text-primary" />
              )}
            </a>
          ) : (
            <div className="flex h-12 w-12 shrink-0 items-center justify-center rounded-lg border border-dashed bg-muted/20 text-muted-foreground">
              <FileText className="h-5 w-5" />
            </div>
          )}

          <div className="min-w-0">
            <div className="flex items-center gap-2 flex-wrap">
              {draft.receiptUrl ? (
                <a
                  href={draft.receiptUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1 text-xs font-semibold text-primary hover:underline truncate max-w-[240px]"
                >
                  <Paperclip className="h-3 w-3 shrink-0" />
                  <span className="truncate">{draft.receiptFileName || 'Attached Receipt'}</span>
                  <ExternalLink className="h-3 w-3 shrink-0" />
                </a>
              ) : (
                <span className="text-xs font-medium text-muted-foreground">No receipt file</span>
              )}
              {!draft.amount && (
                <span className="inline-flex items-center rounded-full bg-amber-500/15 px-2 py-0.5 text-[10px] font-semibold text-amber-700 dark:text-amber-300">
                  Amount needed
                </span>
              )}
            </div>
            <p className="text-[11px] text-muted-foreground mt-0.5">
              Snapped {new Date(draft.submittedAt).toLocaleString()} · Receipt attaches
              automatically on approval
            </p>
          </div>
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          <Button
            type="button"
            variant="ghost"
            size="sm"
            disabled={isPending}
            onClick={handleReject}
            className="text-xs text-muted-foreground hover:text-destructive"
          >
            <Trash2 className="h-3.5 w-3.5 mr-1" /> Discard
          </Button>
          <Button
            type="submit"
            size="sm"
            disabled={isPending}
            className="text-xs bg-emerald-600 hover:bg-emerald-500 text-white"
          >
            <CheckCircle2 className="h-3.5 w-3.5 mr-1.5" />
            {isPending ? 'Posting...' : 'Approve & Post'}
          </Button>
        </div>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3">
        <div className="space-y-1">
          <Label htmlFor={`draft-amount-${draft.id}`} className="text-[11px]">
            Amount (ZAR) *
          </Label>
          <Input
            id={`draft-amount-${draft.id}`}
            type="number"
            inputMode="decimal"
            step="0.01"
            min="0.01"
            placeholder="0.00"
            value={amount}
            onChange={(e) => setAmount(e.target.value)}
            className="font-mono text-sm min-h-9"
            required
          />
        </div>

        <div className="space-y-1">
          <Label className="text-[11px]">Category *</Label>
          <Select value={category} onValueChange={setCategory}>
            <SelectTrigger className="min-h-9 text-xs">
              <SelectValue placeholder="Select category" />
            </SelectTrigger>
            <SelectContent>
              {categories.map((c) => (
                <SelectItem key={c} value={c}>
                  {c}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>

        <div className="space-y-1">
          <Label className="text-[11px]">Division *</Label>
          <Select value={divisionId} onValueChange={setDivisionId}>
            <SelectTrigger className="min-h-9 text-xs">
              <SelectValue placeholder="Select division" />
            </SelectTrigger>
            <SelectContent>
              {divisions.map((d) => (
                <SelectItem key={d.id} value={d.id}>
                  {d.name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>

        <div className="space-y-1">
          <Label htmlFor={`draft-date-${draft.id}`} className="text-[11px]">
            Date *
          </Label>
          <Input
            id={`draft-date-${draft.id}`}
            type="date"
            min={minDate}
            max={todayStr}
            value={date}
            onChange={(e) => setDate(e.target.value)}
            className="text-xs min-h-9"
            required
          />
        </div>

        <div className="space-y-1">
          <Label htmlFor={`draft-desc-${draft.id}`} className="text-[11px]">
            Vendor / Description
          </Label>
          <Input
            id={`draft-desc-${draft.id}`}
            placeholder="e.g. PostNet printing"
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            className="text-xs min-h-9"
          />
        </div>
      </div>
    </form>
  );
}

export function PendingReceiptsQueue({
  drafts,
  divisions,
  categories,
  minDate,
  todayStr,
}: PendingReceiptsQueueProps) {
  const [items, setItems] = React.useState(drafts);

  React.useEffect(() => {
    setItems(drafts);
  }, [drafts]);

  if (items.length === 0) return null;

  return (
    <section
      aria-label="Pending Quick Snap Receipts"
      className="rounded-xl border border-amber-500/30 bg-amber-500/5 p-4 flex flex-col gap-3"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2.5">
          <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-amber-500/15 text-amber-600 dark:text-amber-400">
            <Inbox className="h-4 w-4" />
          </div>
          <div>
            <h3 className="text-sm font-semibold text-foreground flex items-center gap-2">
              Pending Quick Snap Receipts
              <span className="inline-flex items-center rounded-full bg-amber-500/20 px-2 py-0.5 text-xs font-bold text-amber-700 dark:text-amber-300 tabular-nums">
                {items.length}
              </span>
            </h3>
            <p className="text-xs text-muted-foreground">
              Review snapped receipts, confirm the amount &amp; category, then approve to attach the
              receipt and post to the General Ledger.
            </p>
          </div>
        </div>
      </div>

      <div className="flex flex-col gap-3">
        {items.map((draft) => (
          <DraftRowCard
            key={draft.id}
            draft={draft}
            divisions={divisions}
            categories={categories}
            minDate={minDate}
            todayStr={todayStr}
            onResolved={(id) => setItems((prev) => prev.filter((d) => d.id !== id))}
          />
        ))}
      </div>
    </section>
  );
}
