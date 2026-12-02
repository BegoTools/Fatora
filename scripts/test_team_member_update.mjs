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

async function testUpdateMember() {
  const { data: ownerAuth, error: authErr } = await supabase.auth.signInWithPassword({ email, password });
  if (authErr || !ownerAuth.user) {
    console.error('Owner login failed:', authErr);
    process.exitCode = 1;
    return;
  }

  const { data: ownerMember } = await supabase
    .from('team_members')
    .select('*')
    .eq('user_id', ownerAuth.user.id)
    .single();

  console.log('Owner member:', ownerMember);
}

testUpdateMember();
