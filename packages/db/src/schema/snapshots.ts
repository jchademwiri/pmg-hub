import { index, numeric, pgTable, text, timestamp, uuid } from 'drizzle-orm/pg-core';

export const snapshots = pgTable(
  'snapshots',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    period: text('period').notNull().unique(),
    revenue: numeric('revenue', { precision: 12, scale: 2 }).notNull(),
    cashCollected: numeric('cash_collected', { precision: 12, scale: 2 }).notNull().default('0.00'),
    expenses: numeric('expenses', { precision: 12, scale: 2 }).notNull(),
    pmgShare: numeric('pmg_share', { precision: 12, scale: 2 }).notNull().default('0.00'),
    profitPool: numeric('profit_pool', { precision: 12, scale: 2 }).notNull(),
    createdBy: uuid('created_by'),
    status: text('status').notNull().default('locked'),
    notes: text('notes'),
    closedAt: timestamp('closed_at', { withTimezone: true }).defaultNow().notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [index('snapshots_period_idx').on(t.period)],
);

export type Snapshot = typeof snapshots.$inferSelect;
export type NewSnapshot = typeof snapshots.$inferInsert;
