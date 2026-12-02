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

async function checkUser() {
  console.log('--- Checking Owner Account Login ---');
  const { data, error } = await supabase.auth.signInWithPassword({ email, password });

  if (error) {
    console.error('Owner Login Error:', error);
    process.exitCode = 1;
    return;
  }

  console.log('Owner Login Successful! User ID:', data.user.id);

  const { data: member, error: memberErr } = await supabase
    .from('team_members')
    .select('*')
    .eq('user_id', data.user.id);
  console.log('Team Members record:', member, memberErr);

  const { data: teams, error: teamsErr } = await supabase.from('teams').select('*');
  console.log('Teams record:', teams, teamsErr);

  const { data: invites, error: invitesErr } = await supabase.from('team_invitations').select('*');
  console.log('Invitations:', invites, invitesErr);

  const { data: perms, error: permsErr } = await supabase.from('permissions').select('*');
  console.log('Permissions:', perms, permsErr);
}

checkUser();
