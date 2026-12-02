import 'server-only';
import { betterAuth } from 'better-auth';
import { drizzleAdapter } from 'better-auth/adapters/drizzle';
import { magicLink } from 'better-auth/plugins';
import { createAuthMiddleware, APIError } from 'better-auth/api';
import { headers } from 'next/headers';
import { redirect } from 'next/navigation';
import { getDb, invitations, user, eq } from '@pmg/db';
import React, { cache } from 'react';
import {
  createEmailClient,
  MagicLinkEmail,
  DEFAULT_EMAIL_FROM,
  DEFAULT_REPLY_TO,
} from '@pmg/emails';
import { ROLE_HIERARCHY, type Role } from './roles';

// ── Better Auth config ────────────────────────────────────────────────────────

const DEV_TRUSTED_ORIGINS =
  process.env.NODE_ENV !== 'production'
    ? [
        'http://localhost:3000',
        'http://localhost:3001',
        'http://127.0.0.1:3000',
        'http://127.0.0.1:3001',
        'http://192.168.0.190:3000',
        'http://192.168.0.190:3001',
      ]
    : [];

export const auth = betterAuth({
  secret: process.env.BETTER_AUTH_SECRET,
  baseURL: process.env.BETTER_AUTH_URL,
  trustedOrigins: [
    ...(process.env.BETTER_AUTH_URL ? [process.env.BETTER_AUTH_URL] : []),
    'https://admin.playhousemedia.co.za',
    ...DEV_TRUSTED_ORIGINS,
  ],
  database: drizzleAdapter(getDb(), { provider: 'pg' }),

  emailAndPassword: {
    enabled: false,
  },

  plugins: [
    magicLink({
      expiresIn: 600, // 10 minutes in seconds
      sendMagicLink: async ({ email, url }) => {
        if (process.env.NODE_ENV !== 'production') {
          console.log(`\n🔗 [DEV AUTH] Magic Link for ${email}:\n${url}\n`);
        }
        try {
          const apiKey = process.env.PMG_RESEND_API_KEY?.trim();
          if (!apiKey) {
            throw new APIError('INTERNAL_SERVER_ERROR', { message: 'Email service unavailable' });
          }

          const emailClient = createEmailClient({
            apiKey,
            from: `PMG Admin <${DEFAULT_EMAIL_FROM}>`,
            adminEmail: DEFAULT_EMAIL_FROM,
          });

          const { error } = await emailClient({
            to: email,
            subject: 'Sign in to PMG Control Center',
            react: React.createElement(MagicLinkEmail, {
              url,
              expiresIn: '10 minutes',
              companyName: 'Playhouse Media Group',
              primaryColor: '#1d4ed8',
              websiteUrl: 'https://playhousemedia.co.za',
            }),
            replyTo: DEFAULT_REPLY_TO,
          });

          if (error) {
            console.error('[MagicLink Error]', error);
            throw new APIError('INTERNAL_SERVER_ERROR', { message: 'Failed to send email' });
          }
        } catch (err) {
          console.error('[MagicLink Error Catch]', err);
          if (err instanceof APIError) throw err;
          throw new APIError('INTERNAL_SERVER_ERROR', { message: 'Failed to send email' });
        }
      },
    }),
  ],

  user: {
    additionalFields: {
      role: {
        type: 'string',
        required: true,
        defaultValue: 'viewer',
      },
      isActive: {
        type: 'boolean',
        required: true,
        defaultValue: true,
      },
    },
  },

  hooks: {
    before: createAuthMiddleware(async (ctx) => {
      if (ctx.path !== '/sign-in/magic-link') return;

      const email = ctx.body?.email as string | undefined;
      if (!email) {
        throw new APIError('FORBIDDEN', { message: 'Not invited' });
      }

      const existingUser = (await ctx.context.adapter.findOne({
        model: 'user',
        where: [{ field: 'email', value: email }],
      })) as { isActive?: boolean } | null;

      if (existingUser) {
        if (existingUser.isActive === false) {
          throw new APIError('FORBIDDEN', { message: 'Account is inactive' });
        }
      } else {
        const db = getDb();
        const [invitation] = await db
          .select()
          .from(invitations)
          .where(eq(invitations.email, email))
          .limit(1);

        if (!invitation || new Date() > invitation.expiresAt) {
          throw new APIError('FORBIDDEN', { message: 'Not invited' });
        }
      }
    }),

    after: createAuthMiddleware(async (ctx) => {
      if (ctx.path !== '/magic-link/verify') return;

      const newSession = ctx.context.newSession;
      if (!newSession?.user?.email) return;

      const db = getDb();
      try {
        const [invitation] = await db
          .update(invitations)
          .set({ acceptedAt: new Date() })
          .where(eq(invitations.email, newSession.user.email))
          .returning();

        if (invitation && newSession.user.id) {
          await db
            .update(user)
            .set({
              role: invitation.role,
              name: invitation.name,
            })
            .where(eq(user.id, newSession.user.id));
        }
      } catch (err) {
        // Non-fatal: invitation may not exist for legacy users
        console.error('[MagicLink Update Error]', err);
      }
    }),
  },
});

export type Session = typeof auth.$Infer.Session;

// ── Server helpers ────────────────────────────────────────────────────────────

/**
 * Fetches the current session server-side.
 * Redirects to /login if no session exists.
 */
export const getSessionOrRedirect = cache(async () => {
  const session = await auth.api.getSession({ headers: await headers() });
  if (!session || (session.user as { isActive?: boolean }).isActive === false) {
    redirect('/login');
  }
  return session;
});

/**
 * Returns true if the session user's role meets or exceeds the required role.
 */
export function requireRole(session: Session, role: Role): boolean {
  if ((session.user as { isActive?: boolean }).isActive === false) {
    return false;
  }
  const userRole = (session.user as { role?: string }).role as Role | undefined;
  const userLevel = ROLE_HIERARCHY[userRole ?? 'viewer'] ?? 1;
  return userLevel >= ROLE_HIERARCHY[role];
}

/**
 * Verifies an active authenticated session and enforces minimum role.
 */
export async function requireAdminSession(role: Role = 'admin'): Promise<Session> {
  const session = await getSessionOrRedirect();
  if (!requireRole(session, role)) {
    throw new Error(`Unauthorized: ${role} role required.`);
  }
  return session;
}
