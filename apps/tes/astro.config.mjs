// @ts-check
import { defineConfig, envField } from 'astro/config';
import tailwindcss from '@tailwindcss/vite';
import vercel from '@astrojs/vercel';
import react from '@astrojs/react';
import partytown from '@astrojs/partytown';
import sitemap from '@astrojs/sitemap';

// https://astro.build/config
export default defineConfig({
  output: 'server',
  site: 'https://tenderedgesolutions.co.za',

  env: {
    schema: {
      DATABASE_URL: envField.string({ context: 'server', access: 'secret', optional: true }),
      DATABASE_URL_UNPOOLED: envField.string({
        context: 'server',
        access: 'secret',
        optional: true,
      }),
      TES_RESEND_API_KEY: envField.string({ context: 'server', access: 'secret', optional: true }),
      TES_FROM_EMAIL: envField.string({
        context: 'server',
        access: 'secret',
        optional: true,
        default: 'noreply@info.tenderedgesolutions.co.za',
      }),
      TES_ADMIN_EMAIL: envField.string({
        context: 'server',
        access: 'secret',
        optional: true,
        default: 'tenders@tenderedgesolutions.co.za',
      }),
      RESEND_API_KEY: envField.string({ context: 'server', access: 'secret', optional: true }),
      TURNSTILE_SITE_KEY: envField.string({ context: 'client', access: 'public', optional: true }),
      TURNSTILE_SECRET_KEY: envField.string({
        context: 'server',
        access: 'secret',
        optional: true,
      }),
      CLOUDFLARE_R2_ACCOUNT_ID: envField.string({
        context: 'server',
        access: 'secret',
        optional: true,
      }),
      CLOUDFLARE_R2_ACCESS_KEY_ID: envField.string({
        context: 'server',
        access: 'secret',
        optional: true,
      }),
      CLOUDFLARE_R2_SECRET_ACCESS_KEY: envField.string({
        context: 'server',
        access: 'secret',
        optional: true,
      }),
      CLOUDFLARE_R2_BUCKET: envField.string({
        context: 'server',
        access: 'secret',
        optional: true,
        default: 'pmg-hub',
      }),
      PUBLIC_GA_MEASUREMENT_ID: envField.string({
        context: 'client',
        access: 'public',
        optional: true,
        default: 'G-2D8CDLY3DV',
      }),
    },
  },

  vite: {
    plugins: [tailwindcss()],
  },

  adapter: vercel({
    webAnalytics: {
      enabled: true,
    },
  }),

  integrations: [
    react(),
    partytown({ config: { forward: ['dataLayer.push'] } }),
    sitemap({
      // index.astro is SSR so it won't be auto-discovered - add it manually
      customPages: [
        'https://tenderedgesolutions.co.za/',
        'https://tenderedgesolutions.co.za/blog',
        'https://tenderedgesolutions.co.za/templates',
        'https://tenderedgesolutions.co.za/privacy',
        'https://tenderedgesolutions.co.za/terms',
      ],
    }),
  ],
});
