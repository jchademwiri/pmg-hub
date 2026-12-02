import {
  boolean,
  index,
  integer,
  pgEnum,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import { relations, sql } from 'drizzle-orm';
import { income } from './income';
import { expenses } from './expenses';
import { divisions } from './divisions';
import { user } from './auth';

export const clientBillingModeEnum = pgEnum('client_billing_mode', [
  'per_job',
  'monthly_consolidated',
]);

export type ClientBillingMode = (typeof clientBillingModeEnum.enumValues)[number];

export const clients = pgTable(
  'clients',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    name: text('name').notNull(),
    businessName: text('business_name'),
    email: text('email'),
    phone: text('phone'),
    divisionId: uuid('division_id').references(() => divisions.id),
    isActive: boolean('is_active').notNull().default(true),
    isRetainer: boolean('is_retainer').notNull().default(false),
    excludeFromAutoStatements: boolean('exclude_from_auto_statements').notNull().default(false),
    billingMode: clientBillingModeEnum('billing_mode').notNull().default('per_job'),
    consolidatedBillingDay: integer('consolidated_billing_day'),
    userId: text('user_id').references(() => user.id, { onDelete: 'set null' }),
    registrationNumber: text('registration_number'),
    website: text('website'),
    billingAddress: text('billing_address'),
    city: text('city'),
    postalCode: text('postal_code'),
    province: text('province'),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    // updatedAt is managed by the application layer on update. Any database-level operation
    // that bypasses the application (direct SQL fixes, migrations, external services) will
    // leave updatedAt stale. Teams requiring guaranteed accuracy should implement a
    // PostgreSQL trigger.
    updatedAt: timestamp('updated_at', { withTimezone: true }),
    portalInvitationSentAt: timestamp('portal_invitation_sent_at', { withTimezone: true }),
  },
  (t) => [
    index('clients_name_idx').on(t.name),
    index('clients_division_id_idx').on(t.divisionId),
    uniqueIndex('clients_email_unique_idx')
      .on(t.email)
      .where(sql`${t.email} IS NOT NULL`),
    uniqueIndex('clients_user_id_unique_idx')
      .on(t.userId)
      .where(sql`${t.userId} IS NOT NULL`),
  ],
);

export type Client = typeof clients.$inferSelect;
export type NewClient = typeof clients.$inferInsert;

export const clientsRelations = relations(clients, ({ one, many }) => ({
  income: many(income),
  expenses: many(expenses),
  division: one(divisions, {
    fields: [clients.divisionId],
    references: [divisions.id],
  }),
}));

export const clientChangeRequests = pgTable(
  'client_change_requests',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    clientId: uuid('client_id')
      .notNull()
      .references(() => clients.id, { onDelete: 'cascade' }),
    proposedBusinessName: text('proposed_business_name'),
    proposedVatNumber: text('proposed_vat_number'),
    proposedRegistrationNumber: text('proposed_registration_number'),
    proposedBillingEmail: text('proposed_billing_email'),
    proposedBillingAddress: text('proposed_billing_address'),
    status: text('status', { enum: ['pending', 'approved', 'rejected'] })
      .default('pending')
      .notNull(),
    rejectionReason: text('rejection_reason'),
    reviewedBy: text('reviewed_by').references(() => user.id, { onDelete: 'set null' }),
    reviewedAt: timestamp('reviewed_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }),
  },
  (t) => [
    index('client_change_requests_client_id_idx').on(t.clientId),
    index('client_change_requests_reviewed_by_idx').on(t.reviewedBy),
  ],
);

export const clientChangeRequestsRelations = relations(clientChangeRequests, ({ one }) => ({
  client: one(clients, {
    fields: [clientChangeRequests.clientId],
    references: [clients.id],
  }),
  reviewer: one(user, {
    fields: [clientChangeRequests.reviewedBy],
    references: [user.id],
  }),
}));
