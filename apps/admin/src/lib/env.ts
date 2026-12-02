import { z } from 'zod';

const adminEnvSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  DATABASE_URL: z.string().url('DATABASE_URL must be a valid PostgreSQL connection URL'),
  BETTER_AUTH_SECRET: z.string().min(16, 'BETTER_AUTH_SECRET must be set'),
  BETTER_AUTH_URL: z.string().url().optional(),
  CRON_SECRET: z.string().min(1).optional(),
  ADMIN_ACTION_PASSWORD: z.string().min(1).optional(),
  PORTAL_AUTH_URL: z.string().url().optional(),
  IMPERSONATION_SHARED_SECRET: z.string().min(16).optional(),
  UPSTASH_REDIS_REST_URL: z.string().url().optional(),
  UPSTASH_REDIS_REST_TOKEN: z.string().min(1).optional(),
  RESEND_API_KEY: z.string().min(1).optional(),
  PMG_RESEND_API_KEY: z.string().min(1).optional(),
  CLOUDFLARE_R2_ACCOUNT_ID: z.string().min(1).optional(),
  CLOUDFLARE_R2_ACCESS_KEY_ID: z.string().min(1).optional(),
  CLOUDFLARE_R2_SECRET_ACCESS_KEY: z.string().min(1).optional(),
  CLOUDFLARE_R2_BUCKET: z.string().min(1).optional(),
  QUICK_SNAP_PIN: z.string().min(1).optional(),
  QUICK_SNAP_SECRET: z.string().min(16).optional(),
});

export type AdminEnv = z.infer<typeof adminEnvSchema>;

let cachedEnv: AdminEnv | null = null;

/**
 * Validates and returns typed server environment variables for apps/admin.
 * Throws immediately in production if required core secrets are invalid or absent.
 */
export function getAdminEnv(): AdminEnv {
  if (cachedEnv) return cachedEnv;

  const parsed = adminEnvSchema.safeParse(process.env);
  if (!parsed.success) {
    const flattened = parsed.error.flatten().fieldErrors;
    if (process.env.NODE_ENV === 'production') {
      throw new Error(`Invalid admin environment configuration: ${JSON.stringify(flattened)}`);
    }
    console.warn('[admin env] Environment validation warning:', flattened);
    return process.env as unknown as AdminEnv;
  }

  cachedEnv = parsed.data;
  return cachedEnv;
}
