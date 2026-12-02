import { z } from 'zod';

const portalEnvSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  DATABASE_URL: z.string().url('DATABASE_URL must be a valid PostgreSQL connection URL'),
  BETTER_AUTH_SECRET: z.string().min(16, 'BETTER_AUTH_SECRET must be set'),
  BETTER_AUTH_URL: z.string().url().optional(),
  IMPERSONATION_SHARED_SECRET: z.string().min(16).optional(),
  UPSTASH_REDIS_REST_URL: z.string().url().optional(),
  UPSTASH_REDIS_REST_TOKEN: z.string().min(1).optional(),
  RESEND_API_KEY: z.string().min(1).optional(),
  PMG_RESEND_API_KEY: z.string().min(1).optional(),
  TES_RESEND_API_KEY: z.string().min(1).optional(),
  DISABLE_PORTAL_AUTH: z.string().optional(),
});

export type PortalEnv = z.infer<typeof portalEnvSchema>;

let cachedEnv: PortalEnv | null = null;

/**
 * Validates and returns typed server environment variables for apps/portal.
 * Throws immediately in production if required core secrets are invalid or absent.
 */
export function getPortalEnv(): PortalEnv {
  if (cachedEnv) return cachedEnv;

  const parsed = portalEnvSchema.safeParse(process.env);
  if (!parsed.success) {
    const flattened = parsed.error.flatten().fieldErrors;
    if (process.env.NODE_ENV === 'production') {
      throw new Error(`Invalid portal environment configuration: ${JSON.stringify(flattened)}`);
    }
    console.warn('[portal env] Environment validation warning:', flattened);
    return process.env as unknown as PortalEnv;
  }

  cachedEnv = parsed.data;
  return cachedEnv;
}
