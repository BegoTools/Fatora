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

async function debugRLS() {
  const { data: ownerAuth, error: ownerErr } = await supabase.auth.signInWithPassword({ email, password });
  if (ownerErr || !ownerAuth.user) {
    console.error('Owner login failed', ownerErr);
    process.exitCode = 1;
    return;
  }

  console.log('Owner auth uid:', ownerAuth.user.id);

  const { data: ownerMember } = await supabase
    .from('team_members')
    .select('team_id')
    .eq('user_id', ownerAuth.user.id)
    .single();
  console.log('Owner team_id:', ownerMember?.team_id ?? null);

  const { data: invites, error: selectErr } = await supabase.from('team_invitations').select('*');
  console.log('select from team_invitations:', invites, selectErr);
}

debugRLS();
