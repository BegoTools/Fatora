import { createClient } from '@supabase/supabase-js';

const supabaseUrl = process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL;
const supabaseAnonKey = process.env.SUPABASE_ANON_KEY || process.env.VITE_SUPABASE_ANON_KEY;
const email = process.env.TEST_USER_EMAIL;
const password = process.env.TEST_USER_PASSWORD;

if (!supabaseUrl || !supabaseAnonKey || !email || !password) {
  console.error('Required env vars: SUPABASE_URL, SUPABASE_ANON_KEY, TEST_USER_EMAIL, TEST_USER_PASSWORD');
  process.exit(1);
}

const supabase = createClient(supabaseUrl, supabaseAnonKey);

async function inspectSchema() {
  const { error: authErr } = await supabase.auth.signInWithPassword({ email, password });
  if (authErr) {
    console.error('Login failed:', authErr.message);
    process.exitCode = 1;
    return;
  }

  console.log('--- Testing table access ---');
  const tables = [
    'teams',
    'team_members',
    'team_data',
    'team_invitations',
    'permissions',
    'branches',
    'branch_members',
    'audit_events',
  ];

  for (const table of tables) {
    const { data, error } = await supabase.from(table).select('*').limit(1);
    if (error) {
      console.log(`Table '${table}': ERROR ${error.code} - ${error.message}`);
    } else {
      console.log(`Table '${table}': Accessible (sample count: ${data.length})`);
    }
  }
}

inspectSchema();
