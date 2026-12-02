import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';

const root = process.cwd();
const migration = resolve(root, 'supabase/migrations/20260901214042_branches_rls_audit.sql');
const verification = resolve(root, 'supabase/tests/verify_branches_rls_audit.sql');
const client = resolve(root, 'src/services/supabase.ts');

const [migrationSql, verificationSql, clientSource] = await Promise.all([
  readFile(migration, 'utf8'),
  readFile(verification, 'utf8'),
  readFile(client, 'utf8'),
]);

const requirements = [
  ['branches table', /create table if not exists public\.branches/i],
  ['branch membership table', /create table if not exists public\.branch_members/i],
  ['audit table', /create table if not exists public\.audit_events/i],
  ['RLS for branches', /alter table public\.branches enable row level security/i],
  ['RLS for audit events', /alter table public\.audit_events enable row level security/i],
  ['immutable audit permissions', /grant select, insert on public\.audit_events to authenticated/i],
  ['UPDATE policy with check', /for update to authenticated[\s\S]*?with check/i],
  ['anonymous helper revocation', /revoke all on function public\.get_my_team_id\(\) from public/i],
  ['team membership lookup index', /create index if not exists team_members_user_team_idx\s+on public\.team_members \(user_id, team_id\)/i],
  ['audit actor lookup index', /create index if not exists audit_events_actor_occurred_at_idx\s+on public\.audit_events \(actor_id, occurred_at desc\)/i],
];

for (const [label, pattern] of requirements) {
  if (!pattern.test(migrationSql)) throw new Error(`Missing ${label}`);
}

if (/user_metadata/i.test(migrationSql)) {
  throw new Error('Migration must not use user_metadata for authorization');
}
if (/service[_ -]?role|secret[_ -]?key/i.test(clientSource)) {
  throw new Error('Browser Supabase client must not contain a service-role or secret key');
}
if (!/rollback;/i.test(verificationSql) || !/pg_policy/i.test(verificationSql)) {
  throw new Error('SQL verification must be transactional and inspect policies');
}
if (!/unsafe search_path/i.test(verificationSql) || !/aclexplode\(coalesce\(p\.proacl/i.test(verificationSql)) {
  throw new Error('SQL verification must check SECURITY DEFINER search paths and PUBLIC execution');
}

console.log('Supabase A4 static security verification passed.');
