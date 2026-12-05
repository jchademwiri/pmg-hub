import {
  getSnapshotByPeriod,
  getUncategorizedExpensesCount,
  getDraftInvoicesCount,
  getPeriodTotals,
  getReconciliationForPeriod,
} from '@pmg/db';
import { getSASTParts } from '@/lib/format';
import { performMonthClose } from '@/lib/accounting/close-month';

function fiscalYearForPeriod(period: string): number {
  const [pYr, pMo] = period.split('-').map(Number);
  return pMo < 3 ? pYr - 1 : pYr;
}

export async function evaluatePreCloseChecks(period: string) {
  const [uncategorizedExpenses, draftInvoices, totals, recon] = await Promise.all([
    getUncategorizedExpensesCount(period),
    getDraftInvoicesCount(fiscalYearForPeriod(period)),
    getPeriodTotals(period),
    getReconciliationForPeriod(period),
  ]);

  const blockers: string[] = [];
  for (const account of [
    { label: '1010 Cheque Account', record: recon.chequeRecord },
    { label: '1020 Savings Account', record: recon.savingsRecord },
  ]) {
    if (account.record?.status === 'reconciled') continue;
    blockers.push(
      account.record?.status === 'variance'
        ? `${account.label} has an unresolved bank reconciliation variance.`
        : `${account.label} bank statement has not been reconciled for this period.`,
    );
  }
  if (uncategorizedExpenses > 0) {
    blockers.push(`${uncategorizedExpenses} uncategorized expense(s) remain.`);
  }
  if (draftInvoices > 0) {
    blockers.push(`${draftInvoices} draft invoice(s) remain.`);
  }
  if (totals.income === 0 && totals.expenses === 0) {
    blockers.push('No cash receipts or expenses recorded for this period.');
  }

  return {
    uncategorizedExpenses,
    draftInvoices,
    incomeTotal: totals.income,
    expenseTotal: totals.expenses,
    bankReconciled: recon.isFullyReconciled,
    bankChequeStatus: recon.chequeRecord?.status ?? 'missing',
    bankSavingsStatus: recon.savingsRecord?.status ?? 'missing',
    blockers,
  };
}

export async function executeAutoClosePreviousMonth(): Promise<{
  closed: string[];
  skipped: Array<{ period: string; blockers: string[] }>;
}> {
  const { year, month, day } = getSASTParts();
  if (day < 5) return { closed: [], skipped: [] };

  const fyStartYear = month < 2 ? year - 1 : year;
  const prevDate = new Date(year, month - 1, 1);

  const cursor = new Date(fyStartYear, 2, 1); // Fiscal year start: March
  const end = new Date(prevDate.getFullYear(), prevDate.getMonth(), 1);

  const closed: string[] = [];
  const skipped: Array<{ period: string; blockers: string[] }> = [];

  while (cursor <= end) {
    const period = `${cursor.getFullYear()}-${String(cursor.getMonth() + 1).padStart(2, '0')}`;
    const existing = await getSnapshotByPeriod(period);
    if (existing === null) {
      try {
        // Same routine as a manual close, so the same blockers apply and the
        // snapshot is written identically (createdBy: 'system').
        const result = await performMonthClose(period, 'system');
        if (result.error) {
          if (result.blockers?.length) {
            skipped.push({ period, blockers: result.blockers });
          } else {
            console.error(`[autoClosePreviousMonth] Skipped ${period}: ${result.error}`);
          }
        } else {
          closed.push(period);
        }
      } catch (err) {
        console.error(`[autoClosePreviousMonth] Failed for period ${period}:`, err);
      }
    }
    cursor.setMonth(cursor.getMonth() + 1);
  }

  const apiKey = process.env.PMG_RESEND_API_KEY || process.env.RESEND_API_KEY;
  if (skipped.length > 0 && apiKey) {
    try {
      const [
        React,
        { createEmailClient, DEFAULT_EMAIL_FROM, DEFAULT_REPLY_TO, DEFAULT_ADMIN_EMAIL },
      ] = await Promise.all([import('react'), import('@pmg/emails')]);
      const emailClient = createEmailClient({
        apiKey,
        from: DEFAULT_EMAIL_FROM,
        adminEmail: DEFAULT_ADMIN_EMAIL,
      });
      const baseUrl = process.env.NEXT_PUBLIC_ADMIN_URL || 'https://admin.playhousemedia.co.za';
      const todayKey = `${year}-${String(month + 1).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
      const periodList = skipped.map((s) => s.period).join(', ');

      const reactBody = React.createElement(
        'div',
        {
          style: {
            fontFamily: 'sans-serif',
            maxWidth: '600px',
            margin: '0 auto',
            color: '#111827',
          },
        },
        React.createElement(
          'h2',
          { style: { marginBottom: '8px' } },
          'Month-End Auto-Close Skipped',
        ),
        React.createElement(
          'p',
          null,
          'The scheduled month-end auto-close could not lock the following period(s) because required pre-close checks have not passed:',
        ),
        React.createElement(
          'ul',
          null,
          skipped.map((s) =>
            React.createElement(
              'li',
              { key: s.period, style: { marginBottom: '10px' } },
              React.createElement('strong', null, s.period),
              React.createElement(
                'ul',
                null,
                s.blockers.map((b, idx) =>
                  React.createElement('li', { key: `${s.period}-${idx}` }, b),
                ),
              ),
            ),
          ),
        ),
        React.createElement(
          'p',
          { style: { marginTop: '16px' } },
          'Please complete your bank reconciliation and resolve any warnings, then close the month from the dashboard:',
        ),
        React.createElement(
          'p',
          null,
          React.createElement(
            'a',
            {
              href: `${baseUrl}/finance/banking`,
              style: {
                display: 'inline-block',
                padding: '10px 16px',
                backgroundColor: '#2563eb',
                color: '#ffffff',
                textDecoration: 'none',
                borderRadius: '6px',
                marginRight: '8px',
              },
            },
            'Open Banking & Recon',
          ),
          React.createElement(
            'a',
            {
              href: `${baseUrl}/dashboard`,
              style: {
                display: 'inline-block',
                padding: '10px 16px',
                backgroundColor: '#111827',
                color: '#ffffff',
                textDecoration: 'none',
                borderRadius: '6px',
              },
            },
            'Open Dashboard',
          ),
        ),
      );

      await emailClient({
        to: DEFAULT_ADMIN_EMAIL,
        replyTo: DEFAULT_REPLY_TO,
        subject: `Action Required: Auto-close skipped for ${periodList}`,
        react: reactBody,
        idempotencyKey: `auto-close-skipped-${todayKey}-${skipped.map((s) => s.period).join('_')}`,
      });
    } catch (err) {
      console.error('[autoClosePreviousMonth] Failed to send skipped-period email:', err);
    }
  }

  return { closed, skipped };
}
