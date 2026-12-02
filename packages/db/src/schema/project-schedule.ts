import {
  boolean,
  date,
  foreignKey,
  index,
  integer,
  numeric,
  pgEnum,
  pgTable,
  text,
  timestamp,
  uuid,
  varchar,
} from 'drizzle-orm/pg-core';
import { relations } from 'drizzle-orm';
import { clients } from './clients';
import { divisions } from './divisions';
import { billingItems, invoices } from './billing';

// ── Enums ─────────────────────────────────────────────────────────────────────

export const projectScheduleStatusEnum = pgEnum('project_schedule_status', [
  'planned',
  'in_progress',
  'completed',
  'submitted',
  'cancelled',
]);

export const projectSchedulePriorityEnum = pgEnum('project_schedule_priority', [
  'low',
  'normal',
  'high',
  'urgent',
]);

export const projectScheduleOutcomeEnum = pgEnum('project_schedule_outcome', [
  'won',
  'lost',
  'pending',
]);

export const projectTaskStatusEnum = pgEnum('project_task_status', [
  'backlog',
  'in_progress',
  'completed',
]);

export const projectBillingStatusEnum = pgEnum('project_billing_status', [
  'unbilled',
  'ready_to_bill',
  'invoiced',
  'non_billable',
]);

export type ProjectBillingStatus = (typeof projectBillingStatusEnum.enumValues)[number];

// ── Main table ────────────────────────────────────────────────────────────────

export const projectScheduleEntries = pgTable(
  'project_schedule_entries',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    clientId: uuid('client_id')
      .notNull()
      .references(() => clients.id, { onDelete: 'restrict' }),
    divisionId: uuid('division_id').references(() => divisions.id, {
      onDelete: 'restrict',
    }),
    projectReference: text('project_reference').notNull(),
    description: text('description'),
    closingDate: date('closing_date').notNull(),
    effortDays: integer('effort_days').notNull(),
    actualEffortDays: integer('actual_effort_days'),
    bufferDays: integer('buffer_days').notNull().default(5),
    startDate: date('start_date').notNull(),
    targetCompletionDate: date('target_completion_date').notNull(),
    actualCompletionDate: date('actual_completion_date'),
    submissionDate: date('submission_date'),
    status: projectScheduleStatusEnum('status').notNull().default('planned'),
    priority: projectSchedulePriorityEnum('priority').notNull().default('normal'),
    notes: text('notes'),
    sortOrder: integer('sort_order'),
    blockers: text('blockers'),
    outcome: projectScheduleOutcomeEnum('outcome'),
    billingItemId: uuid('billing_item_id').references(() => billingItems.id, {
      onDelete: 'set null',
    }),
    billableQuantity: numeric('billable_quantity', { precision: 10, scale: 2 })
      .notNull()
      .default('1'),
    billableAmount: numeric('billable_amount', { precision: 12, scale: 2 }),
    billingStatus: projectBillingStatusEnum('billing_status').notNull().default('unbilled'),
    billingPeriod: varchar('billing_period', { length: 7 }),
    invoiceId: uuid('invoice_id').references(() => invoices.id, { onDelete: 'set null' }),
    invoicedAt: timestamp('invoiced_at', { withTimezone: true }),
    createdBy: text('created_by').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }),
  },
  (t) => [
    index('project_schedule_status_idx').on(t.status),
    index('project_schedule_closing_date_idx').on(t.closingDate),
    index('project_schedule_client_id_idx').on(t.clientId),
    index('project_schedule_division_id_idx').on(t.divisionId),
    index('project_schedule_billing_item_id_idx').on(t.billingItemId),
    index('project_schedule_billing_queue_idx').on(t.clientId, t.billingStatus, t.billingPeriod),
    index('project_schedule_invoice_id_idx').on(t.invoiceId),
  ],
);

// ── Progress Sections table ───────────────────────────────────────────────────

export const projectProgressSections = pgTable(
  'project_progress_sections',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    projectId: uuid('project_id').notNull(),
    title: text('title').notNull(),
    sortOrder: integer('sort_order').notNull(),
    status: projectTaskStatusEnum('status').notNull().default('backlog'),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }),
  },
  (t) => [
    index('project_progress_sections_project_id_idx').on(t.projectId),
    // Named explicitly - the Drizzle-default name for this FK exceeds
    // Postgres's 63-byte identifier limit and gets silently truncated,
    // which made `db:generate` show a spurious drop+recreate diff forever.
    foreignKey({
      columns: [t.projectId],
      foreignColumns: [projectScheduleEntries.id],
      name: 'project_progress_sections_project_id_fk',
    }).onDelete('cascade'),
  ],
);

// ── Progress Items table ──────────────────────────────────────────────────────

export const projectProgressItems = pgTable(
  'project_progress_items',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    sectionId: uuid('section_id').notNull(),
    task: text('task').notNull(),
    isCompleted: boolean('is_completed').notNull().default(false),
    completedAt: timestamp('completed_at', { withTimezone: true }),
    sortOrder: integer('sort_order').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }),
  },
  (t) => [
    index('project_progress_items_section_id_idx').on(t.sectionId),
    // Named explicitly - see projectProgressSections' FK comment above.
    foreignKey({
      columns: [t.sectionId],
      foreignColumns: [projectProgressSections.id],
      name: 'project_progress_items_section_id_fk',
    }).onDelete('cascade'),
  ],
);

// ── Types ─────────────────────────────────────────────────────────────────────

export type ProjectScheduleEntry = typeof projectScheduleEntries.$inferSelect;
export type NewProjectScheduleEntry = typeof projectScheduleEntries.$inferInsert;

export type ProjectProgressSection = typeof projectProgressSections.$inferSelect;
export type NewProjectProgressSection = typeof projectProgressSections.$inferInsert;

export type ProjectProgressItem = typeof projectProgressItems.$inferSelect;
export type NewProjectProgressItem = typeof projectProgressItems.$inferInsert;

// ── Relations ─────────────────────────────────────────────────────────────────

export const projectScheduleEntriesRelations = relations(
  projectScheduleEntries,
  ({ one, many }) => ({
    client: one(clients, {
      fields: [projectScheduleEntries.clientId],
      references: [clients.id],
    }),
    division: one(divisions, {
      fields: [projectScheduleEntries.divisionId],
      references: [divisions.id],
    }),
    billingItem: one(billingItems, {
      fields: [projectScheduleEntries.billingItemId],
      references: [billingItems.id],
    }),
    invoice: one(invoices, {
      fields: [projectScheduleEntries.invoiceId],
      references: [invoices.id],
    }),
    progressSections: many(projectProgressSections),
  }),
);

export const projectProgressSectionsRelations = relations(
  projectProgressSections,
  ({ one, many }) => ({
    tender: one(projectScheduleEntries, {
      fields: [projectProgressSections.projectId],
      references: [projectScheduleEntries.id],
    }),
    items: many(projectProgressItems),
  }),
);

export const projectProgressItemsRelations = relations(projectProgressItems, ({ one }) => ({
  section: one(projectProgressSections, {
    fields: [projectProgressItems.sectionId],
    references: [projectProgressSections.id],
  }),
}));
