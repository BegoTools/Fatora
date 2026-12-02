import fs from 'fs';
import path from 'path';
import pkg from 'pg';
const { Client } = pkg;

const dbUrl = process.env.SUPABASE_DB_URL;
if (!dbUrl) {
  console.error('Missing SUPABASE_DB_URL environment variable.');
  process.exit(1);
}

async function applyTrigger() {
  const sqlPath = path.resolve(process.cwd(), 'supabase_schema.sql');
  const sql = fs.readFileSync(sqlPath, 'utf8');

  console.log('Connecting to Supabase database...');
  const client = new Client({
    connectionString: dbUrl,
    ssl: { rejectUnauthorized: false },
  });

  try {
    await client.connect();
    console.log('Connected! Executing SQL schema...');
    await client.query(sql);
    console.log('Trigger and RLS policies applied successfully.');
  } catch (err) {
    console.error('Error applying trigger:', err.message);
    process.exitCode = 1;
  } finally {
    await client.end();
  }
}

applyTrigger();
