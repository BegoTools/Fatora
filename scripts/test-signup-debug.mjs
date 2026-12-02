import { createClient } from '@supabase/supabase-js';

const supabaseUrl = process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL;
const supabaseAnonKey = process.env.SUPABASE_ANON_KEY || process.env.VITE_SUPABASE_ANON_KEY;
const email = process.env.TEST_SIGNUP_EMAIL;
const password = process.env.TEST_SIGNUP_PASSWORD;

if (!supabaseUrl || !supabaseAnonKey || !email || !password) {
  console.error('Required env vars: SUPABASE_URL, SUPABASE_ANON_KEY, TEST_SIGNUP_EMAIL, TEST_SIGNUP_PASSWORD');
  process.exit(1);
}

const supabase = createClient(supabaseUrl, supabaseAnonKey);

async function testSignUp() {
  console.log('Testing SignUp with configured Supabase URL...');
  const { data, error } = await supabase.auth.signUp({
    email,
    password,
    options: { data: { name: 'Test Owner' } },
  });

  if (error) {
    console.error('RAW SUPABASE ERROR:', JSON.stringify(error, null, 2));
    process.exitCode = 1;
  } else {
    console.log('SIGNUP SUCCESSFUL! User ID:', data.user?.id, 'Session exists:', !!data.session);
  }
}

testSignUp();
