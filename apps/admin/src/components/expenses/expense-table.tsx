'use client';

import * as React from 'react';
import { Pencil, Trash2, Lock, Paperclip } from 'lucide-react';
import { toast } from 'sonner';
import type { ExpenseRow } from '@pmg/db';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
} from '@/components/ui/dialog';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { formatZAR, fmtDate, formatDivisionAbbr, stripExpenseDescription } from '@/lib/format';
import { confirm } from '@/components/ui/confirm-dialog';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { ExpenseAddForm } from '@/components/expenses/expense-add-form';

interface ExpenseTableProps {
  entries: ExpenseRow[];
  divisions: { id: string; name: string }[];
  categories: string[];
  clients: { id: string; name: string }[];
  deleteAction: (id: string) => Promise<{ error?: string }>;
  updateAction: (id: string, formData: FormData) => Promise<{ error?: string }>;
  closedPeriods?: string[];
  minDate?: string;
}

function ExpenseTableRow({
  entry,
  onEdit,
  deleteAction,
  closedPeriods,
  minDate,
}: {
  entry: ExpenseRow;
  onEdit: (entry: ExpenseRow) => void;
  deleteAction: (id: string) => Promise<{ error?: string }>;
  closedPeriods?: string[];
  minDate?: string;
}) {
  const period = entry.date.slice(0, 7);
  const isLocked = closedPeriods?.includes(period) || (minDate ? entry.date < minDate : false);

  async function handleDeleteClick() {
    const confirmed = await confirm({
      title: 'Delete expense?',
      description: 'This action cannot be undone.',
      confirmText: 'Delete',
      variant: 'destructive',
    });
    if (!confirmed) return;
    const result = await deleteAction(entry.id);
    if (result.error) toast.error(result.error);
  }

  return (
    <TableRow>
      <TableCell className="px-2.5 py-3 text-xs whitespace-nowrap">{fmtDate(entry.date)}</TableCell>
      <TableCell className="px-2.5 py-3 text-xs whitespace-nowrap">
        <span
          className="inline-flex items-center px-1.5 py-0.5 rounded text-[11px] font-semibold tracking-wider bg-muted text-foreground border border-border/50"
          title={entry.divisionName}
        >
          {formatDivisionAbbr(entry.divisionName)}
        </span>
      </TableCell>
      <TableCell
        className="px-2.5 py-3 text-xs text-muted-foreground truncate"
        title={entry.clientName ?? ''}
      >
        {entry.clientName ?? '—'}
      </TableCell>
      <TableCell className="px-2.5 py-3 text-xs truncate" title={entry.category}>
        {entry.category}
      </TableCell>
      <TableCell className="px-2.5 py-3 text-xs truncate" title={entry.description ?? ''}>
        {stripExpenseDescription(entry.description)}
      </TableCell>
      <TableCell className="px-2.5 py-3 text-xs tabular-nums font-medium text-amber-500 whitespace-nowrap text-right">
        −{formatZAR(Number(entry.amount))}
      </TableCell>
      <TableCell className="px-2.5 py-3 text-xs text-center whitespace-nowrap">
        {entry.receiptUrl ? (
          <a
            href={entry.receiptUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-1 text-[11px] font-medium px-2 py-0.5 rounded bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 border border-emerald-500/20 hover:bg-emerald-500/20 transition-colors"
            title={entry.receiptFileName || 'View Receipt'}
          >
            <Paperclip className="size-3" />
            <span>Receipt</span>
          </a>
        ) : (
          <span className="text-[11px] text-muted-foreground/40 italic">None</span>
        )}
      </TableCell>
      <TableCell className="px-2.5 py-3 text-xs text-right whitespace-nowrap">
        <div className="flex items-center justify-end gap-1">
          {isLocked ? (
            <Tooltip>
              <TooltipTrigger asChild>
                <Button variant="ghost" size="icon" className="size-7" disabled>
                  <Lock data-icon className="size-3.5 text-muted-foreground/30" />
                </Button>
              </TooltipTrigger>
              <TooltipContent>Period is closed</TooltipContent>
            </Tooltip>
          ) : (
            <Button variant="ghost" size="icon" className="size-7" onClick={() => onEdit(entry)}>
              <Pencil data-icon className="size-3.5" />
              <span className="sr-only">Edit</span>
            </Button>
          )}
          {!isLocked && (
            <Button variant="ghost" size="icon" className="size-7" onClick={handleDeleteClick}>
              <Trash2 data-icon className="size-3.5 text-muted-foreground hover:text-destructive" />
              <span className="sr-only">Delete</span>
            </Button>
          )}
        </div>
      </TableCell>
    </TableRow>
  );
}

export function ExpenseTable({
  entries,
  divisions,
  categories,
  clients,
  deleteAction,
  updateAction,
  closedPeriods,
  minDate,
}: ExpenseTableProps) {
  const [editingEntry, setEditingEntry] = React.useState<ExpenseRow | null>(null);

  return (
    <>
      <Table className="w-full table-fixed" containerClassName="overflow-x-hidden">
        <TableHeader>
          <TableRow>
            <TableHead className="w-[100px] text-xs px-2.5">Date</TableHead>
            <TableHead className="w-[70px] text-xs px-2.5">Division</TableHead>
            <TableHead className="w-[120px] text-xs px-2.5">Client</TableHead>
            <TableHead className="w-[120px] text-xs px-2.5">Category</TableHead>
            <TableHead className="text-xs px-2.5">Description</TableHead>
            <TableHead className="w-[105px] text-right text-xs px-2.5">Amount</TableHead>
            <TableHead className="w-[85px] text-center text-xs px-2.5">Receipt</TableHead>
            <TableHead className="w-[75px] text-right text-xs px-2.5">Actions</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {entries.map((entry) => (
            <ExpenseTableRow
              key={entry.id}
              entry={entry}
              onEdit={setEditingEntry}
              deleteAction={deleteAction}
              closedPeriods={closedPeriods}
              minDate={minDate}
            />
          ))}
        </TableBody>
      </Table>

      <Dialog open={!!editingEntry} onOpenChange={(open) => !open && setEditingEntry(null)}>
        <DialogContent className="sm:max-w-2xl" onPointerDownOutside={(e) => e.preventDefault()}>
          <DialogHeader>
            <DialogTitle>Edit Expense</DialogTitle>
            <DialogDescription>
              Update expense details, reassign division or category, and preview or replace the
              attached receipt.
            </DialogDescription>
          </DialogHeader>

          {editingEntry && (
            <ExpenseAddForm
              key={editingEntry.id}
              mode="edit"
              initialData={editingEntry}
              divisions={divisions}
              categories={categories}
              clients={clients}
              minDate={minDate}
              createAction={async (fd) => {
                const result = await updateAction(editingEntry.id, fd);
                if (!result.error) setEditingEntry(null);
                return result;
              }}
              onCancel={() => setEditingEntry(null)}
            />
          )}
        </DialogContent>
      </Dialog>
    </>
  );
}
