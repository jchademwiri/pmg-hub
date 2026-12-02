'use server';

import { z } from 'zod';
import { revalidatePath } from 'next/cache';
import { getDb, invitations, user, session, eq, and } from '@pmg/db';
import { getSessionOrRedirect, requireRole } from '@/lib/auth';
import {
  createEmailClient,
  InvitationEmail,
  DEFAULT_EMAIL_FROM,
  DEFAULT_REPLY_TO,
  DEFAULT_ADMIN_EMAIL,
} from '@pmg/emails';
import React from 'react';

// ── Zod schemas ───────────────────────────────────────────────────────────────

const InviteSchema = z.object({
  name: z.string().min(1, 'Name is required').max(100),
  email: z.string().email(),
  role: z.enum(['super_admin', 'admin', 'viewer']),
});

const UpdateRoleSchema = z.object({
  role: z.enum(['super_admin', 'admin', 'viewer']),
});

// ── Role guard ────────────────────────────────────────────────────────────────

/**
 * Verifies the current session belongs to a super_admin.
 * Returns { error: 'Forbidden' } if not, or null if authorized.
 */
async function requireSuperAdmin(): Promise<{ error: string } | null> {
  const session = await getSessionOrRedirect();
  if (!requireRole(session, 'super_admin')) {
    return { error: 'Forbidden' };
  }
  return null;
}

// ── Actions ───────────────────────────────────────────────────────────────────

export async function inviteUser(formData: FormData): Promise<{ error?: string }> {
  const guard = await requireSuperAdmin();
  if (guard) return guard;

  const raw = Object.fromEntries(formData);
  const result = InviteSchema.safeParse(raw);
  if (!result.success) {
    return { error: result.error.issues[0]?.message ?? 'Validation error' };
  }

  const { name, email, role } = result.data;
  const db = getDb();

  try {
    // Check for duplicate email in invitations
    const existingInvitation = await db
      .select({ id: invitations.id })
      .from(invitations)
      .where(eq(invitations.email, email))
      .limit(1);

    if (existingInvitation.length > 0) {
      return { error: 'Email already invited' };
    }

    // Check for duplicate email in users table
    const existingUser = await db
      .select({ id: user.id })
      .from(user)
      .where(eq(user.email, email))
      .limit(1);

    if (existingUser.length > 0) {
      return { error: 'User is already registered' };
    }

    const currentSession = await getSessionOrRedirect();
    const invitedBy = currentSession.user.id;

    const token = crypto.randomUUID();
    const expiresAt = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000);

    await db.insert(invitations).values({
      name,
      email,
      role,
      token,
      expiresAt,
      invitedBy,
    });

    // Send invitation email via Resend using the InvitationEmail template
    const appUrl = process.env.BETTER_AUTH_URL;
    if (!appUrl) {
      return { error: 'BETTER_AUTH_URL is not configured' };
    }
    const inviteUrl = `${appUrl}/invite?token=${token}`;

    const apiKey = process.env.PMG_RESEND_API_KEY?.trim();
    if (!apiKey) {
      return { error: 'Email service is not configured' };
    }

    const emailClient = createEmailClient({
      apiKey,
      from: `PMG Admin <${DEFAULT_EMAIL_FROM}>`,
      adminEmail: DEFAULT_EMAIL_FROM,
    });

    const { error: emailError } = await emailClient({
      to: email,
      cc: DEFAULT_ADMIN_EMAIL,
      subject: 'You have been invited to PMG Control Center',
      react: React.createElement(InvitationEmail, {
        recipientName: name,
        role,
        inviteUrl,
        expiresIn: '7 days',
        invitedByName: currentSession.user.name ?? undefined,
        companyName: 'Playhouse Media Group',
        primaryColor: '#1d4ed8',
        websiteUrl: 'https://playhousemedia.co.za',
      }),
      replyTo: DEFAULT_REPLY_TO,
    });

    if (emailError) {
      return { error: 'Failed to send email' };
    }

    revalidatePath('/settings/users');
    return {};
  } catch {
    return { error: 'Something went wrong' };
  }
}

export async function revokeUser(userId: string): Promise<{ error?: string }> {
  const guard = await requireSuperAdmin();
  if (guard) return guard;

  const db = getDb();

  try {
    // Prevent revoking the last active super_admin
    const targetUserArr = await db
      .select({ role: user.role })
      .from(user)
      .where(eq(user.id, userId))
      .limit(1);
    const targetUser = targetUserArr[0];

    if (targetUser?.role === 'super_admin') {
      const activeSuperAdmins = await db
        .select({ id: user.id })
        .from(user)
        .where(and(eq(user.role, 'super_admin'), eq(user.isActive, true)));

      if (activeSuperAdmins.length <= 1) {
        return { error: 'Cannot revoke the last active super admin' };
      }
    }

    // Invalidate all sessions for the user using Drizzle ORM (type-safe)
    await db.delete(session).where(eq(session.userId, userId));

    // Mark user as inactive using Drizzle ORM (type-safe)
    await db.update(user).set({ isActive: false }).where(eq(user.id, userId));

    revalidatePath('/settings/users');
    return {};
  } catch {
    return { error: 'Something went wrong' };
  }
}

export async function reactivateUser(userId: string): Promise<{ error?: string }> {
  const guard = await requireSuperAdmin();
  if (guard) return guard;

  const db = getDb();

  try {
    // Mark user as active using Drizzle ORM (type-safe)
    await db.update(user).set({ isActive: true }).where(eq(user.id, userId));

    revalidatePath('/settings/users');
    return {};
  } catch {
    return { error: 'Something went wrong' };
  }
}

export async function deleteUser(userId: string): Promise<{ error?: string }> {
  const guard = await requireSuperAdmin();
  if (guard) return guard;

  const db = getDb();

  try {
    // Prevent deleting the last active super_admin
    const targetUserArr = await db
      .select({ role: user.role })
      .from(user)
      .where(eq(user.id, userId))
      .limit(1);
    const targetUser = targetUserArr[0];

    if (targetUser?.role === 'super_admin') {
      const activeSuperAdmins = await db
        .select({ id: user.id })
        .from(user)
        .where(and(eq(user.role, 'super_admin'), eq(user.isActive, true)));

      if (activeSuperAdmins.length <= 1) {
        return { error: 'Cannot delete the last active super admin' };
      }
    }

    // Delete user (sessions should cascade, or depends on db schema, but we'll delete directly)
    await db.delete(user).where(eq(user.id, userId));

    revalidatePath('/settings/users');
    return {};
  } catch {
    return { error: 'Something went wrong' };
  }
}

export async function updateUserName(
  userId: string,
  formData: FormData,
): Promise<{ error?: string }> {
  const guard = await requireSuperAdmin();
  if (guard) return guard;

  const name = (formData.get('name') as string | null)?.trim();
  if (!name || name.length < 1) return { error: 'Name cannot be empty' };
  if (name.length > 100) return { error: 'Name too long' };

  try {
    const db = getDb();
    // Update user name using Drizzle ORM (type-safe)
    await db.update(user).set({ name }).where(eq(user.id, userId));
    revalidatePath('/settings/users');
    return {};
  } catch {
    return { error: 'Something went wrong' };
  }
}

export async function updateUserRole(
  userId: string,
  formData: FormData,
): Promise<{ error?: string }> {
  const guard = await requireSuperAdmin();
  if (guard) return guard;

  const raw = Object.fromEntries(formData);
  const result = UpdateRoleSchema.safeParse(raw);
  if (!result.success) {
    return { error: result.error.issues[0]?.message ?? 'Validation error' };
  }

  const { role } = result.data;

  try {
    const db = getDb();

    // If demoting from super_admin, prevent if it's the last one
    const targetUserArr = await db
      .select({ role: user.role })
      .from(user)
      .where(eq(user.id, userId))
      .limit(1);
    const targetUser = targetUserArr[0];

    if (targetUser?.role === 'super_admin' && role !== 'super_admin') {
      const activeSuperAdmins = await db
        .select({ id: user.id })
        .from(user)
        .where(and(eq(user.role, 'super_admin'), eq(user.isActive, true)));

      if (activeSuperAdmins.length <= 1) {
        return { error: 'Cannot demote the last active super admin' };
      }
    }

    // Update role using Drizzle ORM (type-safe)
    await db.update(user).set({ role }).where(eq(user.id, userId));

    revalidatePath('/settings/users');
    return {};
  } catch {
    return { error: 'Something went wrong' };
  }
}

export async function resendInvitation(invitationId: string): Promise<{ error?: string }> {
  const guard = await requireSuperAdmin();
  if (guard) return guard;

  const db = getDb();

  try {
    const [invitation] = await db
      .select()
      .from(invitations)
      .where(eq(invitations.id, invitationId))
      .limit(1);

    if (!invitation) return { error: 'Invitation not found' };

    const token = crypto.randomUUID();
    const expiresAt = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000);

    await db
      .update(invitations)
      .set({
        token,
        expiresAt,
      })
      .where(eq(invitations.id, invitationId));

    const appUrl = process.env.BETTER_AUTH_URL;
    if (!appUrl) return { error: 'BETTER_AUTH_URL is not configured' };

    const inviteUrl = `${appUrl}/invite?token=${token}`;

    const apiKey = process.env.PMG_RESEND_API_KEY?.trim();
    if (!apiKey) {
      return { error: 'Email service is not configured' };
    }

    const emailClient = createEmailClient({
      apiKey,
      from: `PMG Admin <${DEFAULT_EMAIL_FROM}>`,
      adminEmail: DEFAULT_EMAIL_FROM,
    });

    const { error: emailError } = await emailClient({
      to: invitation.email,
      cc: DEFAULT_ADMIN_EMAIL,
      subject: 'You have been invited to PMG Control Center',
      react: React.createElement(InvitationEmail, {
        recipientName: invitation.name,
        role: invitation.role,
        inviteUrl,
        expiresIn: '7 days',
        companyName: 'Playhouse Media Group',
        primaryColor: '#1d4ed8',
        websiteUrl: 'https://playhousemedia.co.za',
      }),
      replyTo: DEFAULT_REPLY_TO,
    });

    if (emailError) return { error: 'Failed to resend email' };

    revalidatePath('/settings/users');
    return {};
  } catch {
    return { error: 'Something went wrong' };
  }
}

export async function deleteInvitation(invitationId: string): Promise<{ error?: string }> {
  const guard = await requireSuperAdmin();
  if (guard) return guard;

  const db = getDb();

  try {
    await db.delete(invitations).where(eq(invitations.id, invitationId));
    revalidatePath('/settings/users');
    return {};
  } catch {
    return { error: 'Something went wrong' };
  }
}
