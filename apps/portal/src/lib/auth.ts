import 'server-only';
import { betterAuth } from 'better-auth';
import { drizzleAdapter } from 'better-auth/adapters/drizzle';
import { magicLink } from 'better-auth/plugins';
import { createAuthMiddleware, APIError } from 'better-auth/api';
import { headers } from 'next/headers';
import { getDb, clients, user, eq, and } from '@pmg/db';
import React from 'react';
import {
  createEmailClient,
  MagicLinkEmail,
  BRAND_REPLY_TO,
  resolveDefaultFromEmail,
  resolveResendApiKey,
} from '@pmg/emails';
import { resolveAllowedPortalOrigin, resolvePortalBrandByHost } from './brand';

const getBaseURL = () => {
  // Helper to check if a URL contains localhost or 127.0.0.1
  const isLocalUrl = (url: string) => url.includes('localhost') || url.includes('127.0.0.1');

  // Check env vars in order, rejecting local URLs (mirrors getPortalBaseUrl logic)
  if (process.env.PORTAL_AUTH_URL && !isLocalUrl(process.env.PORTAL_AUTH_URL)) {
    return process.env.PORTAL_AUTH_URL;
  }
  if (process.env.PORTAL_URL && !isLocalUrl(process.env.PORTAL_URL)) {
    return process.env.PORTAL_URL;
  }
  if (process.env.BETTER_AUTH_URL && !isLocalUrl(process.env.BETTER_AUTH_URL)) {
    return process.env.BETTER_AUTH_URL;
  }
  if (process.env.VERCEL_ENV === 'preview') return 'https://client.playhousemedia.co.za';
  if (process.env.VERCEL_ENV === 'production' || process.env.NODE_ENV === 'production') {
    return 'https://portal.playhousemedia.co.za';
  }
  if (process.env.VERCEL_URL) return `https://${process.env.VERCEL_URL}`;
  return (
    process.env.PORTAL_AUTH_URL ||
    process.env.PORTAL_URL ||
    process.env.BETTER_AUTH_URL ||
    'http://localhost:3001'
  );
};

const resolvedBaseURL = getBaseURL();

export const portalAuth = betterAuth({
  secret: process.env.BETTER_AUTH_SECRET,
  baseURL: resolvedBaseURL,
  trustedOrigins: [
    ...(process.env.PORTAL_AUTH_URL ? [process.env.PORTAL_AUTH_URL] : []),
    ...(process.env.PORTAL_URL ? [process.env.PORTAL_URL] : []),
    ...(process.env.BETTER_AUTH_URL ? [process.env.BETTER_AUTH_URL] : []),
    ...(process.env.VERCEL_URL ? [`https://${process.env.VERCEL_URL}`] : []),
    'https://portal.playhousemedia.co.za',
    'https://portal.tenderedgesolutions.co.za',
    'https://client.playhousemedia.co.za',
    ...(process.env.NODE_ENV !== 'production'
      ? [
          'http://localhost:3000',
          'http://localhost:3001',
          'http://localhost:3002',
          'http://127.0.0.1:3000',
          'http://127.0.0.1:3001',
          'http://127.0.0.1:3002',
          'http://192.168.0.190:3000',
          'http://192.168.0.190:3001',
        ]
      : []),
  ],
  database: drizzleAdapter(getDb(), { provider: 'pg' }),

  emailAndPassword: {
    enabled: false,
  },

  plugins: [
    magicLink({
      expiresIn: 600, // 10 minutes in seconds
      sendMagicLink: async ({ email, url }, request) => {
        let reqHost: string | null =
          request?.headers?.get('x-forwarded-host') || request?.headers?.get('host') || null;
        if (!reqHost) {
          try {
            const h = await headers();
            reqHost = h.get('x-forwarded-host') || h.get('host');
          } catch {
            // headers() unavailable outside request context
          }
        }

        const brand = resolvePortalBrandByHost(reqHost);
        const allowedOrigin = resolveAllowedPortalOrigin(reqHost);
        let magicLinkUrl = url;
        if (allowedOrigin) {
          try {
            const parsed = new URL(url);
            magicLinkUrl = `${allowedOrigin}${parsed.pathname}${parsed.search}`;
          } catch {
            magicLinkUrl = url;
          }
        }

        if (process.env.NODE_ENV !== 'production') {
          console.log(`\n🔗 [DEV AUTH] Magic Link for ${email}:\n${magicLinkUrl}\n`);
        }

        try {
          const apiKey = resolveResendApiKey(brand.companyName);
          if (!apiKey) {
            throw new APIError('INTERNAL_SERVER_ERROR', { message: 'Failed to send email' });
          }

          const fromEmail = resolveDefaultFromEmail(brand.companyName);
          const emailClient = createEmailClient({
            apiKey,
            from: `${brand.companyName} <${fromEmail}>`,
            adminEmail: fromEmail,
          });

          const { error } = await emailClient({
            to: email,
            subject: `Access your ${brand.portalTitle}`,
            react: React.createElement(MagicLinkEmail, {
              url: magicLinkUrl,
              expiresIn: '10 minutes',
              companyName: brand.companyName,
              primaryColor: brand.primaryColorHex,
              websiteUrl: brand.websiteUrl,
            }),
            replyTo: BRAND_REPLY_TO[brand.key],
          });

          if (error) {
            console.error('[MagicLink Error]', error);
            throw new APIError('INTERNAL_SERVER_ERROR', { message: 'Failed to send email' });
          }
        } catch (e) {
          console.error('[sendMagicLink failed]', e);
          throw new APIError('INTERNAL_SERVER_ERROR', { message: 'Failed to send email' });
        }
      },
    }),
  ],

  hooks: {
    before: createAuthMiddleware(async (ctx) => {
      if (ctx.path !== '/sign-in/magic-link') return;

      const body = ctx.body as { email?: string };
      const email = body?.email?.toLowerCase();
      if (!email) return;

      const db = getDb();
      const [client] = await db
        .select()
        .from(clients)
        .where(and(eq(clients.email, email), eq(clients.isActive, true)))
        .limit(1);

      if (!client) {
        // Also check if they are an admin/super_admin in the user table
        const [adminUser] = await db.select().from(user).where(eq(user.email, email)).limit(1);

        if (
          !adminUser ||
          adminUser.isActive === false ||
          !['admin', 'super_admin'].includes(adminUser.role || '')
        ) {
          throw new APIError('FORBIDDEN', {
            message: 'No active client account found for this email.',
          });
        }
      }
    }),

    after: createAuthMiddleware(async (ctx) => {
      if (ctx.path !== '/magic-link/verify') return;

      const newSession = ctx.context.newSession;
      if (!newSession?.user?.email) return;

      const db = getDb();
      const email = newSession.user.email.toLowerCase();

      // Do NOT auto-link admin/super_admin users to client records.
      // Admins have their own user record (created by the admin auth) and should
      // NOT be linked to a client — otherwise getPortalSession() will always
      // return that client for this user, breaking both normal portal access
      // and impersonation.
      const [dbUser] = await db.select().from(user).where(eq(user.email, email)).limit(1);

      if (dbUser && ['admin', 'super_admin'].includes(dbUser.role || '')) {
        return;
      }

      const [client] = await db.select().from(clients).where(eq(clients.email, email)).limit(1);

      if (client && !client.userId) {
        await db
          .update(clients)
          .set({ userId: newSession.user.id, updatedAt: new Date() })
          .where(eq(clients.id, client.id));
      }
    }),
  },
});
