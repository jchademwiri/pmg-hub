import 'dotenv/config';
import { sql } from 'drizzle-orm';
import { db } from './client';

const DIRECTOR_REMUNERATION_CODE = '5120';
const INCOME_TAX_EXPENSE_CODE = '5160';
const DIRECTOR_SALARY_EXPENSE_CATEGORY = 'Director Salary';

/**
 * One-time, idempotent repair for `expenses` rows created by
 * postBankReconciliationAllocations() before this fix landed.
 *
 * Two defects are reported/repaired:
 *
 *  1. Outflows allocated to 5120 (Director's Remuneration) were mirrored with
 *     the chart-account name — or whatever free-text category the operator
 *     typed — instead of the canonical 'Director Salary'. Every OpEx and
 *     division aggregate filters on that exact category, so those rows silently
 *     inflated Operating Expenses and division totals.
 *
 *  2. Outflows allocated to 5160 (Income Tax Expense) created an operational
 *     `expenses` row at all. 5160 is a non-cash accrual: the journal entry is
 *     correct and stays, but the operational row is noise.
 *
 * Detection is deliberately narrow. Only rows whose journal entry is a
 * reconciliation entry (journal line description starts with
 * 'Bank reconciliation (') are matched, so genuine salary/bonus expenses
 * created elsewhere in the app keep their existing categories untouched.
 *
 * Defect 1 is repaired automatically. Defect 2 is REPORTED ONLY — deleting
 * operational rows would leave `journal_entries.source_id` pointing at a row
 * that no longer exists, so that decision is left to a human with the list in
 * hand.
 *
 * Usage (run once per environment: Neon `main` and `preview/dev`):
 *   bun run db:backfill-reconciliation-expenses             # dry run (default)
 *   bun run db:backfill-reconciliation-expenses --apply     # write changes
 */
function reconciliationExpenseRows(accountCode: string) {
  return sql`
    SELECT DISTINCT
      e.id,
      e.date,
      e.category,
      e.amount,
      e.description
    FROM expenses e
    INNER JOIN journal_entries je
      ON je.source_module = 'expense'
     AND je.source_table  = 'expenses'
     AND je.source_id     = e.id
     AND je.status        = 'posted'
    INNER JOIN journal_lines jl
      ON jl.journal_entry_id = je.id
    INNER JOIN chart_accounts ca
      ON ca.id = jl.account_id
     AND ca.code = ${accountCode}
    WHERE jl.description LIKE 'Bank reconciliation (%'
  `;
}

function formatZar(value: string | number): string {
  return `R ${Number(value).toLocaleString('en-ZA', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;
}

async function main() {
  const apply = process.argv.includes('--apply');
  console.log(
    `[backfill-reconciliation-expenses] Starting${apply ? ' (APPLY — rows will be updated)' : ' (DRY RUN — pass --apply to write)'}...`,
  );

  // ── 1. 5120 rows whose category is not the canonical value ────────────────
  const directorRes = await db.execute(sql`
    WITH recon AS (${reconciliationExpenseRows(DIRECTOR_REMUNERATION_CODE)})
    SELECT *
    FROM recon
    WHERE LOWER(COALESCE(category, '')) <> LOWER(${DIRECTOR_SALARY_EXPENSE_CATEGORY})
    ORDER BY date, id
  `);
  const directorRows = directorRes.rows as Array<{
    id: string;
    date: string;
    category: string;
    amount: string;
    description: string | null;
  }>;

  const directorTotal = directorRows.reduce((sum, row) => sum + Number(row.amount), 0);
  console.log(
    `[backfill-reconciliation-expenses] 5120 rows with a non-canonical category: ${directorRows.length} (${formatZar(directorTotal)})`,
  );
  for (const row of directorRows) {
    console.log(
      `  ${row.date}  ${row.id}  ${formatZar(row.amount)}  "${row.category}" -> "${DIRECTOR_SALARY_EXPENSE_CATEGORY}"  (${row.description ?? 'no description'})`,
    );
  }

  if (apply && directorRows.length > 0) {
    await db.execute(sql`
      WITH recon AS (${reconciliationExpenseRows(DIRECTOR_REMUNERATION_CODE)})
      UPDATE expenses e
      SET category   = ${DIRECTOR_SALARY_EXPENSE_CATEGORY},
          updated_at = now()
      FROM recon r
      WHERE e.id = r.id
        AND LOWER(COALESCE(e.category, '')) <> LOWER(${DIRECTOR_SALARY_EXPENSE_CATEGORY})
    `);
    console.log(
      `[backfill-reconciliation-expenses] Updated ${directorRows.length} row(s) to "${DIRECTOR_SALARY_EXPENSE_CATEGORY}".`,
    );
  }

  // ── 2. 5160 operational rows (report only) ────────────────────────────────
  const taxRes = await db.execute(sql`
    WITH recon AS (${reconciliationExpenseRows(INCOME_TAX_EXPENSE_CODE)})
    SELECT *
    FROM recon
    ORDER BY date, id
  `);
  const taxRows = taxRes.rows as Array<{
    id: string;
    date: string;
    category: string;
    amount: string;
    description: string | null;
  }>;
  const taxTotal = taxRows.reduce((sum, row) => sum + Number(row.amount), 0);

  console.log(
    `[backfill-reconciliation-expenses] 5160 operational expense rows (non-cash — review manually): ${taxRows.length} (${formatZar(taxTotal)})`,
  );
  for (const row of taxRows) {
    console.log(
      `  ${row.date}  ${row.id}  ${formatZar(row.amount)}  "${row.category}"  (${row.description ?? 'no description'})`,
    );
  }
  if (taxRows.length > 0) {
    console.log(
      '  These rows are reported only. Deleting them would orphan journal_entries.source_id;',
    );
    console.log('  remove them from /finance/expenses after confirming the GL entry is right.');
  }

  console.log(
    `[backfill-reconciliation-expenses] Done. ${apply ? 'Applied' : 'Dry run — nothing written; re-run with --apply.'}`,
  );
  process.exit(0);
}

main().catch((err) => {
  console.error('[backfill-reconciliation-expenses] Failed:', err);
  process.exit(1);
});
