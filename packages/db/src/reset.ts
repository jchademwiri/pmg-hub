// packages/db/src/reset.ts
// Truncates all table data - preserves schema, tables, and types
import { config } from 'dotenv';
import { dirname, resolve } from 'path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';

const currentDir = dirname(fileURLToPath(import.meta.url));

config({ path: resolve(currentDir, '../.env') });
config({ path: resolve(currentDir, '../../../.env'), override: false });
config({ path: resolve(currentDir, '../../../.env.local'), override: false });

const url = process.env.DATABASE_URL_UNPOOLED;
if (!url) throw new Error('DATABASE_URL_UNPOOLED is not set');
if (process.env.NODE_ENV === 'production') {
  throw new Error('Refusing to run db reset in production.');
}

const isLocalHost = /^(postgres:\/\/|postgresql:\/\/)[^@]*@(localhost|127\.0\.0\.1)[:/]/.test(url);
const client = new pg.Client({
  connectionString: url,
  ssl: isLocalHost ? false : { rejectUnauthorized: true },
});
await client.connect();

console.log('⚠️  Truncating all table data...');

await client.query(`
  truncate table
    snapshots,
    leads,
    expenses,
    income,
    clients,
    divisions,
    aws_pricing,
    expense_categories
  restart identity cascade
`);

console.log('✅ All data cleared. Schema intact.');
await client.end();
