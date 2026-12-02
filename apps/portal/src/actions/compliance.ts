'use server';

import { z } from 'zod';
import { revalidatePath } from 'next/cache';
import {
  addComplianceRecord as dbAddComplianceRecord,
  deleteComplianceRecord as dbDeleteComplianceRecord,
  updateComplianceRecord as dbUpdateComplianceRecord,
  ensureComplianceDocumentType,
  complianceDocuments,
  eq,
  and,
} from '@pmg/db';
import { getScopedPortalDb } from '@/lib/portal-session';

const UUID_SCHEMA = z.string().uuid();

const ComplianceSchema = z
  .object({
    documentType: z.string().min(1),
    customName: z.string().optional(),
    expiryDate: z
      .string()
      .regex(/^\d{4}-\d{2}-\d{2}$/, 'Must be YYYY-MM-DD')
      .refine((date) => {
        const d = new Date(date);
        return !isNaN(d.getTime()) && date === d.toISOString().split('T')[0];
      }, 'Invalid date'),
  })
  .superRefine((data, ctx) => {
    if (data.documentType === 'CUSTOM' && !data.customName?.trim()) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'Custom Document Name is required when Document Type is CUSTOM',
        path: ['customName'],
      });
    }
  });

async function resolveAndPersistDocumentType(
  documentType: string,
  customName?: string,
): Promise<{ documentType: string; customName: null }> {
  if (documentType === 'CUSTOM') {
    const trimmed = (customName ?? '').trim();
    await ensureComplianceDocumentType(trimmed);
    return { documentType: trimmed, customName: null };
  }
  return { documentType, customName: null };
}

export async function addClientComplianceRecord(formData: FormData): Promise<{ error?: string }> {
  const { client } = await getScopedPortalDb();

  try {
    const raw = Object.fromEntries(formData) as Record<string, string>;
    if (raw.customName === '') delete raw.customName;

    const result = ComplianceSchema.safeParse(raw);
    if (!result.success) {
      return { error: result.error.issues[0]?.message ?? 'Validation error' };
    }

    const parsed = result.data;
    const resolved = await resolveAndPersistDocumentType(parsed.documentType, parsed.customName);

    await dbAddComplianceRecord({
      ...parsed,
      ...resolved,
      clientId: client.id,
      uploadedBy: 'CLIENT',
      uploadedById: client.id,
    });

    revalidatePath('/compliance');
    revalidatePath('/dashboard');

    return {};
  } catch (e) {
    console.error('addClientComplianceRecord failed:', e);
    return { error: 'Failed to save compliance record. Please try again.' };
  }
}

export async function deleteClientComplianceRecord(id: string): Promise<{ error?: string }> {
  const { client, run } = await getScopedPortalDb();

  try {
    if (!UUID_SCHEMA.safeParse(id).success) {
      return { error: 'Invalid record identifier.' };
    }

    const docs = await run((db) =>
      db
        .select()
        .from(complianceDocuments)
        .where(and(eq(complianceDocuments.id, id), eq(complianceDocuments.clientId, client.id)))
        .limit(1),
    );
    const doc = docs[0];

    if (!doc) {
      return { error: 'Unauthorized' };
    }

    await dbDeleteComplianceRecord(id);

    revalidatePath('/compliance');
    revalidatePath('/dashboard');

    return {};
  } catch (e) {
    console.error('deleteClientComplianceRecord failed:', e);
    return { error: 'Failed to delete compliance record. Please try again.' };
  }
}

export async function updateClientComplianceRecord(
  id: string,
  formData: FormData,
): Promise<{ error?: string }> {
  const { client, run } = await getScopedPortalDb();

  try {
    if (!UUID_SCHEMA.safeParse(id).success) {
      return { error: 'Invalid record identifier.' };
    }

    const docs = await run((db) =>
      db
        .select()
        .from(complianceDocuments)
        .where(and(eq(complianceDocuments.id, id), eq(complianceDocuments.clientId, client.id)))
        .limit(1),
    );
    const doc = docs[0];

    if (!doc) {
      return { error: 'Unauthorized' };
    }

    const raw = Object.fromEntries(formData) as Record<string, string>;
    if (raw.customName === '') delete raw.customName;

    const result = ComplianceSchema.safeParse(raw);
    if (!result.success) {
      return { error: result.error.issues[0]?.message ?? 'Validation error' };
    }

    const parsed = result.data;
    const resolved = await resolveAndPersistDocumentType(parsed.documentType, parsed.customName);

    await dbUpdateComplianceRecord(id, {
      ...parsed,
      ...resolved,
    });

    revalidatePath('/compliance');
    revalidatePath('/dashboard');

    return {};
  } catch (e) {
    console.error('updateClientComplianceRecord failed:', e);
    return { error: 'Failed to update compliance record. Please try again.' };
  }
}
