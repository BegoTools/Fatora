import { createClient } from '@supabase/supabase-js';

const supabaseUrl = process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL;
const supabaseAnonKey = process.env.SUPABASE_ANON_KEY || process.env.VITE_SUPABASE_ANON_KEY;
const ownerEmail = process.env.TEST_USER_EMAIL;
const ownerPassword = process.env.TEST_USER_PASSWORD;
const employeePassword = process.env.TEST_EMPLOYEE_PASSWORD;

if (!supabaseUrl || !supabaseAnonKey || !ownerEmail || !ownerPassword || !employeePassword) {
  console.error('Required env vars: SUPABASE_URL, SUPABASE_ANON_KEY, TEST_USER_EMAIL, TEST_USER_PASSWORD, TEST_EMPLOYEE_PASSWORD');
  process.exit(1);
}

const supabase = createClient(supabaseUrl, supabaseAnonKey);
const authSupabase = createClient(supabaseUrl, supabaseAnonKey, {
  auth: {
    storageKey: 'fatora-erp-employee-provisioning',
    persistSession: false,
    autoRefreshToken: false,
    detectSessionInUrl: false,
  },
});

async function runTest() {
  const { data: ownerAuth, error: ownerErr } = await supabase.auth.signInWithPassword({
    email: ownerEmail,
    password: ownerPassword,
  });

  if (ownerErr || !ownerAuth.user) {
    console.error('Failed owner login:', ownerErr);
    process.exitCode = 1;
    return;
  }

  const { data: ownerMember, error: memErr } = await supabase
    .from('team_members')
    .select('id, team_id, role, name, email')
    .eq('user_id', ownerAuth.user.id)
    .single();

  if (memErr || !ownerMember) {
    console.error('Failed to fetch owner team member:', memErr);
    process.exitCode = 1;
    return;
  }

  const empEmail = `emp_test_${Date.now()}@example.com`;
  const empName = 'Test Employee';
  const initialRole = 'employee';
  const inviteToken = crypto.randomUUID();

  const { error: invitationError } = await supabase
    .from('team_invitations')
    .insert([{
      team_id: ownerMember.team_id,
      email: empEmail,
      name: empName,
      role: initialRole,
      token: inviteToken,
    }])
    .select();

  if (invitationError) {
    console.error('Team invitation insertion error:', invitationError);
    process.exitCode = 1;
    return;
  }

  const { error: signUpErr } = await authSupabase.auth.signUp({
    email: empEmail,
    password: employeePassword,
    options: { data: { name: empName, invite_token: inviteToken } },
  });

  if (signUpErr) {
    console.error('Employee signUp Error:', signUpErr);
    process.exitCode = 1;
    return;
  }

  await new Promise(r => setTimeout(r, 1000));
  const { data: empMember } = await supabase.from('team_members').select('*').eq('email', empEmail);
  console.log('Employee team member query result:', empMember);
}

runTest();
