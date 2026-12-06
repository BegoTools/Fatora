import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';

const root = process.cwd();
const migration = resolve(root, 'supabase/migrations/20260901214042_branches_rls_audit.sql');
const verification = resolve(root, 'supabase/tests/verify_branches_rls_audit.sql');
const phase1Migration = resolve(root, 'supabase/migrations/20261202020000_phase1_updates_and_support.sql');
const phase1Verification = resolve(root, 'supabase/tests/verify_phase1_updates_support.sql');
const h1Migration = resolve(root, 'supabase/migrations/20261207000000_h1_team_data_rbac_and_rpcs.sql');
const h1Verification = resolve(root, 'supabase/tests/verify_h1_team_data_rbac.sql');
const client = resolve(root, 'src/services/supabase.ts');

const [migrationSql, verificationSql, phase1MigrationSql, phase1VerificationSql, h1MigrationSql, h1VerificationSql, clientSource] = await Promise.all([
  readFile(migration, 'utf8'),
  readFile(verification, 'utf8'),
  readFile(phase1Migration, 'utf8'),
  readFile(phase1Verification, 'utf8'),
  readFile(h1Migration, 'utf8'),
  readFile(h1Verification, 'utf8'),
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

const phase1Requirements = [
  ['app_releases table', /create table if not exists public\.app_releases/i],
  ['update_incidents table', /create table if not exists public\.update_incidents/i],
  ['support_tickets table', /create table if not exists public\.support_tickets/i],
  ['RLS for app_releases', /alter table public\.app_releases enable row level security/i],
  ['RLS for update_incidents', /alter table public\.update_incidents enable row level security/i],
  ['RLS for support_tickets', /alter table public\.support_tickets enable row level security/i],
  ['append-only update_incidents grants', /grant select, insert on table public\.update_incidents to authenticated/i],
  ['append-only support_tickets grants', /grant select, insert on table public\.support_tickets to authenticated/i],
  ['private incident guard', /create or replace function private\.enforce_update_incident_scope/i],
  ['private support ticket guard', /create or replace function private\.enforce_support_ticket_scope/i],
];

for (const [label, pattern] of phase1Requirements) {
  if (!pattern.test(phase1MigrationSql)) throw new Error(`Missing Phase 1 ${label}`);
}

if (/user_metadata/i.test(phase1MigrationSql)) {
  throw new Error('Phase 1 migration must not use user_metadata for authorization');
}
if (!/rollback;/i.test(phase1VerificationSql) || !/aclexplode\(coalesce\(p\.proacl/i.test(phase1VerificationSql)) {
  throw new Error('Phase 1 SQL verification must be transactional and inspect PUBLIC execution');
}

const h1Requirements = [
  ['admin-only team_data select', /create policy "Administrators can view raw team data"[\s\S]*?is_team_administrator/i],
  ['admin-only team_data update', /create policy "Administrators can update raw team data"[\s\S]*?is_team_administrator/i],
  ['get_scoped_team_data rpc', /create or replace function public\.get_scoped_team_data\(\)/i],
  ['get_team_data_version rpc', /create or replace function public\.get_team_data_version\(\)/i],
  ['save_scoped_team_data rpc', /create or replace function public\.save_scoped_team_data/i],
  ['redact item costs', /create or replace function private\.redact_item_costs/i],
  ['public revocation', /revoke all on function public\.save_scoped_team_data\(jsonb, bigint\) from public, anon/i],
];

for (const [label, pattern] of h1Requirements) {
  if (!pattern.test(h1MigrationSql)) throw new Error(`Missing H1 ${label}`);
}

if (/user_metadata/i.test(h1MigrationSql)) {
  throw new Error('H1 migration must not use user_metadata for authorization');
}
if (!/rollback;/i.test(h1VerificationSql) || !/aclexplode\(coalesce\(p\.proacl/i.test(h1VerificationSql)) {
  throw new Error('H1 SQL verification must be transactional and inspect PUBLIC execution');
}

console.log('Supabase A4 + Phase 1 + H1 static security verification passed.');
