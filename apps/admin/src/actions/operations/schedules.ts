'use server';

import { z } from 'zod';
import { revalidatePath } from 'next/cache';
import { getDb, projectScheduleEntries, clients, eq } from '@pmg/db';
import type { NewProjectScheduleEntry, ProjectScheduleEntry } from '@pmg/db';
import {
  createProjectScheduleEntry as createEntry,
  updateProjectScheduleEntry as updateEntry,
  cancelProjectScheduleEntry as cancelEntry,
  transitionProjectStatus as transitionStatus,
  recalculateProjectWaterfall,
} from '@pmg/db';
import { getSessionOrRedirect } from '@/lib/auth';
import { hasSessionRole } from '@/lib/roles';

// ── Validation Schema ─────────────────────────────────────────────────────────

const ProjectScheduleSchema = z.object({
  clientId: z.string().min(1, 'A client is required.'),
  divisionId: z.string().optional(),
  projectReference: z.string().min(1, 'Tender reference is required.'),
  description: z.string().optional(),
  closingDate: z.string().min(1, 'Closing date is required.'),
  effortDays: z.coerce.number().int().positive('Effort must be greater than 0.'),
  bufferDays: z.coerce.number().int().min(0).default(5),
  // startDate intentionally omitted — system-assigned by recalculateProjectWaterfall
  priority: z.enum(['low', 'normal', 'high', 'urgent']).default('normal'),
  notes: z.string().optional(),
  blockers: z.string().optional(),
});

const validStatuses = ['planned', 'in_progress', 'completed', 'submitted', 'cancelled'] as const;

function isProjectScheduleStatus(status: string): status is ProjectScheduleEntry['status'] {
  return validStatuses.includes(status as ProjectScheduleEntry['status']);
}

// ── Server Actions ────────────────────────────────────────────────────────────

export async function createProjectScheduleEntry(formData: FormData): Promise<{ error?: string }> {
  const session = await getSessionOrRedirect();
  if (!hasSessionRole(session, 'admin')) {
    return { error: 'Unauthorized: Admin role required.' };
  }

  try {
    const raw = Object.fromEntries(formData) as Record<string, string>;
    if (raw.divisionId === '__none__') delete raw.divisionId;
    if (raw.description === '') delete raw.description;
    if (raw.notes === '') delete raw.notes;
    if (raw.blockers === '') delete raw.blockers;

    // Validate form input
    const parsed = ProjectScheduleSchema.safeParse(raw);
    if (!parsed.success) {
      return { error: parsed.error.issues[0]?.message ?? 'Validation error' };
    }

    const {
      clientId,
      divisionId,
      projectReference,
      description,
      closingDate,
      effortDays,
      bufferDays,
      priority,
      notes,
      blockers,
    } = parsed.data;

    // Verify client exists
    const db = getDb();
    const [client] = await db
      .select({ id: clients.id })
      .from(clients)
      .where(eq(clients.id, clientId))
      .limit(1);
    if (!client) {
      return { error: 'Selected client not found.' };
    }

    // Insert with provisional dates — recalculateProjectWaterfall() below
    // overwrites startDate and targetCompletionDate with the correct chained values.
    const provisionalStart = new Date().toISOString().split('T')[0];
    const provisionalCompletion = new Date(provisionalStart);
    provisionalCompletion.setDate(provisionalCompletion.getDate() + effortDays);

    await createEntry({
      clientId,
      divisionId: divisionId ?? null,
      projectReference,
      description: description ?? null,
      closingDate,
      effortDays,
      bufferDays,
      startDate: provisionalStart,
      targetCompletionDate: provisionalCompletion.toISOString().split('T')[0],
      status: 'planned',
      priority,
      notes: notes ?? null,
      blockers: blockers ?? null,
      createdBy: session.user.id,
    });

    await recalculateProjectWaterfall();
    revalidatePath('/projects');
    revalidatePath('/projects/list');
    revalidatePath('/projects/timeline');
    return {};
  } catch (e) {
    console.error('createProjectScheduleEntry failed:', e);
    return { error: 'Failed to save. Please try again.' };
  }
}

export async function updateProjectScheduleEntry(
  id: string,
  formData: FormData,
): Promise<{ error?: string }> {
  const session = await getSessionOrRedirect();
  if (!hasSessionRole(session, 'admin')) {
    return { error: 'Unauthorized: Admin role required.' };
  }

  try {
    const raw = Object.fromEntries(formData) as Record<string, string>;
    if (raw.divisionId === '__none__') delete raw.divisionId;
    if (raw.description === '') delete raw.description;
    if (raw.notes === '') delete raw.notes;
    if (raw.blockers === '') delete raw.blockers;

    const parsed = ProjectScheduleSchema.safeParse(raw);
    if (!parsed.success) {
      return { error: parsed.error.issues[0]?.message ?? 'Validation error' };
    }

    const {
      clientId,
      divisionId,
      projectReference,
      description,
      closingDate,
      effortDays,
      bufferDays,
      priority,
      notes,
      blockers,
    } = parsed.data;

    // startDate and targetCompletionDate are not accepted from the form —
    // recalculateProjectWaterfall() will set the correct chained dates.
    await updateEntry(id, {
      clientId,
      divisionId: divisionId ?? null,
      projectReference,
      description: description ?? null,
      closingDate,
      effortDays,
      bufferDays,
      priority,
      notes: notes ?? null,
      blockers: blockers ?? null,
    });

    await recalculateProjectWaterfall();
    revalidatePath('/projects');
    revalidatePath('/projects/list');
    revalidatePath('/projects/timeline');
    return {};
  } catch (e) {
    console.error('updateProjectScheduleEntry failed:', e);
    return { error: 'Failed to save. Please try again.' };
  }
}

const UpdateProjectScheduleJsonSchema = z.object({
  notes: z.string().optional().nullable(),
  blockers: z.string().optional().nullable(),
  actualEffortDays: z.coerce.number().min(0).optional().nullable(),
  outcome: z.enum(['won', 'lost', 'pending']).optional().nullable(),
  priority: z.enum(['low', 'normal', 'high', 'urgent']).optional(),
});

export async function updateProjectScheduleEntryJson(
  id: string,
  data: Record<string, unknown>,
): Promise<{ error?: string }> {
  const session = await getSessionOrRedirect();
  if (!hasSessionRole(session, 'admin')) {
    return { error: 'Unauthorized: Admin role required.' };
  }

  try {
    const validation = UpdateProjectScheduleJsonSchema.safeParse(data);
    if (!validation.success) {
      return { error: validation.error.issues[0]?.message ?? 'Invalid update data' };
    }
    const validated = validation.data;

    // Build partial update from the validated data object
    const update: Partial<NewProjectScheduleEntry> = {};
    if (validated.notes !== undefined) update.notes = validated.notes;
    if (validated.blockers !== undefined) update.blockers = validated.blockers;
    if (validated.actualEffortDays !== undefined)
      update.actualEffortDays = validated.actualEffortDays;
    if (validated.outcome !== undefined) update.outcome = validated.outcome;
    if (validated.priority !== undefined) update.priority = validated.priority;

    await updateEntry(id, update);

    await recalculateProjectWaterfall();
    revalidatePath('/projects');
    revalidatePath('/projects/list');
    revalidatePath('/projects/timeline');
    return {};
  } catch (e) {
    console.error('updateProjectScheduleEntryJson failed:', e);
    return { error: 'Failed to update. Please try again.' };
  }
}

export async function cancelProjectScheduleEntry(id: string): Promise<{ error?: string }> {
  const session = await getSessionOrRedirect();
  if (!hasSessionRole(session, 'admin')) {
    return { error: 'Unauthorized: Admin role required.' };
  }

  try {
    await cancelEntry(id);
    await recalculateProjectWaterfall();
    revalidatePath('/projects');
    revalidatePath('/projects/list');
    revalidatePath('/projects/timeline');
    return {};
  } catch (e) {
    console.error('cancelProjectScheduleEntry failed:', e);
    return { error: 'Failed to cancel tender.' };
  }
}

export async function transitionProjectStatusAction(
  id: string,
  newStatus: string,
): Promise<{ error?: string }> {
  const session = await getSessionOrRedirect();
  if (!hasSessionRole(session, 'admin')) {
    return { error: 'Unauthorized: Admin role required.' };
  }

  try {
    if (!isProjectScheduleStatus(newStatus)) {
      return { error: 'Invalid status transition.' };
    }

    // Validate status transition
    const db = getDb();
    const [entry] = await db
      .select({ id: projectScheduleEntries.id, status: projectScheduleEntries.status })
      .from(projectScheduleEntries)
      .where(eq(projectScheduleEntries.id, id))
      .limit(1);

    if (!entry) return { error: 'Tender not found.' };

    const transitions: Record<string, string[]> = {
      planned: ['in_progress', 'cancelled'],
      in_progress: ['completed', 'cancelled', 'planned'],
      completed: ['submitted', 'cancelled', 'planned'],
      submitted: ['planned'],
      cancelled: ['planned'],
    };

    const allowed = transitions[entry.status] ?? [];
    if (!allowed.includes(newStatus)) {
      return { error: `Cannot transition from '${entry.status}' to '${newStatus}'.` };
    }

    await transitionStatus(id, newStatus);
    await recalculateProjectWaterfall();
    revalidatePath('/projects');
    revalidatePath('/projects/list');
    revalidatePath('/projects/timeline');
    return {};
  } catch (e) {
    console.error('transitionProjectStatusAction failed:', e);
    return { error: 'Failed to update status.' };
  }
}

export async function reorderProjectsAction(ids: string[]): Promise<{ error?: string }> {
  const session = await getSessionOrRedirect();
  if (!hasSessionRole(session, 'admin')) {
    return { error: 'Unauthorized: Admin role required.' };
  }

  try {
    const db = getDb();
    for (let i = 0; i < ids.length; i++) {
      const id = ids[i];
      if (!id) continue;
      await db
        .update(projectScheduleEntries)
        .set({ sortOrder: i + 1, updatedAt: new Date() })
        .where(eq(projectScheduleEntries.id, id));
    }

    await recalculateProjectWaterfall();
    revalidatePath('/projects');
    revalidatePath('/projects/list');
    revalidatePath('/projects/timeline');
    return {};
  } catch (e) {
    console.error('reorderProjectsAction failed:', e);
    return { error: 'Failed to reorder queue.' };
  }
}
