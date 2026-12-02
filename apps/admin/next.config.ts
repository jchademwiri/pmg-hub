import type { NextConfig } from 'next';
import { loadEnvConfig } from '@next/env';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const appDir = dirname(fileURLToPath(import.meta.url));
const monorepoRoot = resolve(appDir, '../..');
loadEnvConfig(monorepoRoot);

const isDev = process.env.NODE_ENV !== 'production';

const SECURITY_HEADERS = [
  { key: 'Strict-Transport-Security', value: 'max-age=31536000; includeSubDomains' },
  { key: 'X-Frame-Options', value: 'DENY' },
  { key: 'X-Content-Type-Options', value: 'nosniff' },
  { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
  { key: 'Permissions-Policy', value: 'camera=(), microphone=(), geolocation=()' },
  {
    key: 'Content-Security-Policy',
    value: [
      "default-src 'self'",
      "script-src 'self' 'unsafe-inline' 'unsafe-eval' https://va.vercel-scripts.com",
      "style-src 'self' 'unsafe-inline'",
      "font-src 'self' data: https://fonts.gstatic.com",
      "img-src 'self' data: blob: https:",
      "connect-src 'self' https://vitals.vercel-insights.com",
      "object-src 'none'",
      "base-uri 'self'",
      "form-action 'self'",
      "frame-ancestors 'none'",
    ].join('; '),
  },
];

const nextConfig: NextConfig = {
  serverExternalPackages: ['takumi-pdf', '@takumi-rs/helpers', '@takumi-rs/core'],
  outputFileTracingRoot: monorepoRoot,
  outputFileTracingIncludes: {
    '/**': [
      './public/logo/**/*',
      './node_modules/takumi-pdf/pkg/takumi_pdf_wasm_bg.wasm',
      '../../node_modules/takumi-pdf/pkg/takumi_pdf_wasm_bg.wasm',
      '../../node_modules/.bun/takumi-pdf@*/node_modules/takumi-pdf/pkg/takumi_pdf_wasm_bg.wasm',
      '../../packages/billing/src/pdf/takumi_pdf_wasm_bg.wasm',
      '../../packages/billing/node_modules/takumi-pdf/pkg/takumi_pdf_wasm_bg.wasm',
    ],
  },
  outputFileTracingExcludes: {
    '*': [
      'node_modules/@swc/core-linux-x64-gnu/**',
      'node_modules/@swc/core-linux-x64-musl/**',
      'node_modules/@swc/core-win32-x64-msvc/**',
      'node_modules/@esbuild/**',
      'node_modules/@playwright/**',
      'node_modules/playwright/**',
      'node_modules/@testing-library/**',
      'node_modules/vitest/**',
    ],
  },
  experimental: {
    agentUpgrade: 'security',
    optimizePackageImports: [
      'lucide-react',
      'radix-ui',
      '@radix-ui/react-select',
      'recharts',
      'date-fns',
    ],
    serverActions: {
      bodySizeLimit: '25mb',
      allowedOrigins: isDev
        ? ['admin.playhousemedia.co.za', 'localhost:3000', '192.168.0.190:3000']
        : ['admin.playhousemedia.co.za'],
    },
  },
  async headers() {
    return [
      {
        source: '/(.*)',
        headers: SECURITY_HEADERS,
      },
    ];
  },
  async redirects() {
    return [
      {
        source: '/leads/:id',
        destination: '/relationships/leads/:id',
        permanent: true,
      },
      {
        source: '/leads',
        destination: '/relationships/leads',
        permanent: true,
      },
    ];
  },
  ...(isDev
    ? { allowedDevOrigins: ['192.168.0.190', '192.168.0.190:3000', '192.168.0.190:3001'] }
    : {}),
};

export default nextConfig;
