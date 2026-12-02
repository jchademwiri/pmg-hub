import { Resend } from 'resend';
import type React from 'react';
import { render } from '@react-email/components';

export interface ResendConfig {
  apiKey: string;
  from: string;
  adminEmail: string;
}

export interface EmailPayload {
  to: string;
  subject: string;
  react: React.ReactElement;
  text?: string;
  replyTo?: string;
  cc?: string | string[];
  bcc?: string | string[];
  attachments?: {
    filename?: string | false;
    content?: string | Buffer;
    path?: string;
  }[];
  idempotencyKey?: string;
}

export interface SendResult {
  data: { id: string } | null;
  error: { message: string; name: string } | null;
}

const MAX_SEND_RETRIES = 2;
const RETRY_DELAYS_MS = [250, 750];

function isRetryableEmailError(message: string, name?: string): boolean {
  const combined = `${name ?? ''} ${message}`.toLowerCase();
  return (
    combined.includes('rate_limit') ||
    combined.includes('429') ||
    combined.includes('500') ||
    combined.includes('502') ||
    combined.includes('503') ||
    combined.includes('504') ||
    combined.includes('timeout') ||
    combined.includes('econnreset') ||
    combined.includes('etimedout') ||
    combined.includes('network')
  );
}

/**
 * Sends a single email via the Resend API with bounded retry on transient 429/5xx/network errors.
 * Instantiates a new Resend client per call using the provided config.
 * Never throws - errors are returned in the `error` field.
 */
export async function sendEmail(config: ResendConfig, payload: EmailPayload): Promise<SendResult> {
  const resend = new Resend(config.apiKey);

  for (let attempt = 0; attempt <= MAX_SEND_RETRIES; attempt++) {
    try {
      const { data, error } = await resend.emails.send(
        {
          from: config.from,
          to: payload.to,
          subject: payload.subject,
          react: payload.react,
          ...(payload.text ? { text: payload.text } : {}),
          attachments: payload.attachments,
          replyTo: payload.replyTo,
          cc: payload.cc,
          bcc: payload.bcc,
        },
        payload.idempotencyKey ? { idempotencyKey: payload.idempotencyKey } : undefined,
      );
      if (!error) {
        return { data: data ?? null, error: null };
      }
      if (attempt < MAX_SEND_RETRIES && isRetryableEmailError(error.message, error.name)) {
        await new Promise((r) => setTimeout(r, RETRY_DELAYS_MS[attempt] ?? 750));
        continue;
      }
      return { data: null, error: { message: error.message, name: error.name } };
    } catch (err) {
      const e = err instanceof Error ? err : new Error(String(err));
      if (attempt < MAX_SEND_RETRIES && isRetryableEmailError(e.message, e.name)) {
        await new Promise((r) => setTimeout(r, RETRY_DELAYS_MS[attempt] ?? 750));
        continue;
      }
      return { data: null, error: { message: e.message, name: e.name } };
    }
  }

  return {
    data: null,
    error: { message: 'Email delivery failed after retries', name: 'RetryExhausted' },
  };
}

/**
 * Renders a React Email component to HTML string.
 * Used to pre-render email templates before sending.
 */
export async function renderEmailTemplate(component: React.ReactElement): Promise<string> {
  return await render(component);
}

/**
 * Factory that closes over a ResendConfig and returns a bound sendEmail.
 * Use this to avoid repeating config on every call.
 */
export function createEmailClient(
  config: ResendConfig,
): (payload: EmailPayload) => Promise<SendResult> {
  return (payload: EmailPayload) => sendEmail(config, payload);
}
