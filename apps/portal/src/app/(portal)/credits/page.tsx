import * as React from 'react';
import { getScopedPortalDb } from '@/lib/portal-session';
import { creditNotes, eq, desc } from '@pmg/db';
import { Card, CardContent } from '@/components/ui/card';
import { PiggyBank } from 'lucide-react';

function formatCurrency(val: string | number) {
  const num = typeof val === 'string' ? parseFloat(val) : val;
  return new Intl.NumberFormat('en-ZA', { style: 'currency', currency: 'ZAR' }).format(num);
}

function formatDate(d: Date | string) {
  const date = typeof d === 'string' ? new Date(d) : d;
  return date.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
}

export default async function CreditNotesPage() {
  const { client, run } = await getScopedPortalDb();

  // Fetch credit notes within RLS client context
  const allCredits = await run((db) =>
    db
      .select()
      .from(creditNotes)
      .where(eq(creditNotes.clientId, client.id))
      .orderBy(desc(creditNotes.createdAt))
      .limit(500),
  );

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-xl font-bold text-white md:text-2xl">Credit Notes</h1>
        <p className="text-xs text-muted-foreground mt-1">
          Review credits issued and applied to your account.
        </p>
      </div>

      <Card className="bg-[#0a0f1d] border-white/5">
        <CardContent className="p-0">
          {allCredits.length === 0 ? (
            <div className="flex flex-col items-center justify-center py-12 text-center">
              <PiggyBank className="size-8 text-muted-foreground/30 mb-3" />
              <p className="text-sm font-semibold text-white">No credit notes found</p>
              <p className="text-xs text-muted-foreground mt-1">
                You do not have any credit notes on your account.
              </p>
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full table-fixed text-left border-collapse">
                <thead>
                  <tr className="border-b border-white/5 text-[10px] font-bold uppercase tracking-wider text-muted-foreground/70 bg-white/[0.01]">
                    <th className="px-4 py-3 w-[150px]">Credit Note #</th>
                    <th className="px-4 py-3 w-[110px]">Date</th>
                    <th className="px-4 py-3 text-right w-[120px]">Amount</th>
                    <th className="px-4 py-3 text-right w-[120px]">Remaining</th>
                    <th className="px-4 py-3 w-[100px]">Status</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-white/5 text-xs">
                  {allCredits.map((credit) => (
                    <tr key={credit.id} className="hover:bg-white/[0.01] transition-colors">
                      <td className="px-4 py-3 font-semibold text-white font-mono truncate">
                        {credit.documentNumber}
                      </td>
                      <td className="px-4 py-3 text-muted-foreground whitespace-nowrap">
                        {formatDate(credit.createdAt)}
                      </td>
                      <td className="px-4 py-3 text-right text-muted-foreground whitespace-nowrap">
                        {formatCurrency(credit.amount)}
                      </td>
                      <td className="px-4 py-3 text-right font-bold text-white whitespace-nowrap">
                        {formatCurrency(credit.amountRemaining ?? '0.00')}
                      </td>
                      <td className="px-4 py-3 whitespace-nowrap">
                        <span
                          className={`inline-block text-[10px] font-semibold uppercase px-2 py-0.5 rounded-full ${
                            credit.status === 'active'
                              ? 'bg-emerald-500/10 text-emerald-400'
                              : 'bg-white/10 text-muted-foreground'
                          }`}
                        >
                          {credit.status}
                        </span>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
