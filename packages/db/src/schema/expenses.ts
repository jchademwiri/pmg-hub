import { index, pgTable, text, timestamp, uuid, numeric, date, check } from 'drizzle-orm/pg-core';
import { relations, sql } from 'drizzle-orm';
import { divisions } from './divisions';
import { clients } from './clients';

export const expenses = pgTable(
  'expenses',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    date: date('date').notNull(),
    divisionId: uuid('division_id')
      .notNull()
      .references(() => divisions.id, { onDelete: 'restrict' }), // restrict: prevent division deletion while financial records exist
    category: text('category').notNull(),
    clientId: uuid('client_id').references(() => clients.id, { onDelete: 'set null' }), // Optional link to a client
    description: text('description'),
    amount: numeric('amount', { precision: 12, scale: 2 }).notNull(),
    receiptUrl: text('receipt_url'),
    receiptFileName: text('receipt_file_name'),
    receiptFileSize: numeric('receipt_file_size'),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    // updatedAt is managed by the application layer on update. Any database-level operation
    // that bypasses the application (direct SQL fixes, migrations, external services) will
    // leave updatedAt stale. Teams requiring guaranteed accuracy should implement a
    // PostgreSQL trigger.
    updatedAt: timestamp('updated_at', { withTimezone: true }),
  },
  (t) => [
    check('expenses_amount_positive', sql`${t.amount} > 0`),
    index('expenses_date_idx').on(t.date),
    index('expenses_division_id_idx').on(t.divisionId),
    index('expenses_category_idx').on(t.category),
    index('expenses_client_id_idx').on(t.clientId),
  ],
);

export type Expense = typeof expenses.$inferSelect;
export type NewExpense = typeof expenses.$inferInsert;

export const expensesRelations = relations(expenses, ({ one }) => ({
  division: one(divisions, {
    fields: [expenses.divisionId],
    references: [divisions.id],
  }),
  client: one(clients, {
    fields: [expenses.clientId],
    references: [clients.id],
  }),
}));

export const expenseDrafts = pgTable(
  'expense_drafts',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    status: text('status').notNull().default('pending'), // 'pending' | 'approved' | 'rejected'
    date: date('date').notNull(),
    divisionId: uuid('division_id').references(() => divisions.id, { onDelete: 'set null' }),
    category: text('category'),
    description: text('description'),
    amount: numeric('amount', { precision: 12, scale: 2 }), // Optional on mobile snap; required on approval
    receiptUrl: text('receipt_url'),
    receiptFileName: text('receipt_file_name'),
    receiptFileSize: numeric('receipt_file_size'),
    submittedAt: timestamp('submitted_at', { withTimezone: true }).defaultNow().notNull(),
    reviewedBy: text('reviewed_by'),
    reviewedAt: timestamp('reviewed_at', { withTimezone: true }),
    approvedExpenseId: uuid('approved_expense_id').references(() => expenses.id, {
      onDelete: 'set null',
    }),
  },
  (t) => [
    check('expense_drafts_amount_positive', sql`${t.amount} IS NULL OR ${t.amount} > 0`),
    check('expense_drafts_status_valid', sql`${t.status} IN ('pending', 'approved', 'rejected')`),
    index('expense_drafts_status_submitted_idx').on(t.status, t.submittedAt),
    index('expense_drafts_division_id_idx').on(t.divisionId),
  ],
);

export type ExpenseDraft = typeof expenseDrafts.$inferSelect;
export type NewExpenseDraft = typeof expenseDrafts.$inferInsert;

export const expenseDraftsRelations = relations(expenseDrafts, ({ one }) => ({
  division: one(divisions, {
    fields: [expenseDrafts.divisionId],
    references: [divisions.id],
  }),
  approvedExpense: one(expenses, {
    fields: [expenseDrafts.approvedExpenseId],
    references: [expenses.id],
  }),
}));
