import type { AppState, User } from '@/types';
import { idbGet, idbSetMany } from './idb';

export type Scope = Pick<User, 'id' | 'role'>;
export type Strategy = 'accept_cloud' | 'keep_local' | 'merge_local_sales';
export interface OperationRef { kind: string; documentId?: string }
export interface PendingOperation extends OperationRef {
  id: string;
  baseVersion: number | null;
  createdAt: string;
  attempts: number;
  reason: 'pending' | 'unconfirmed' | 'conflict';
  dependsOn: string[];
}
export interface SyncOutbox {
  deviceId: string;
  userId?: string;
  role?: string;
  operations: PendingOperation[];
  conflict?: boolean;
  // A scoped RPC accepts a complete state, not an operation id. Retain the
  // exact intent until we can prove whether a timed-out request was committed.
  sending?: { id: string; version: number; state: AppState; corrections?: Decision['corrections'] };
}
export const outboxKey = (team: string) => 'syncOutbox:' + team;
export const baseKey = (team: string) => 'syncBase:' + team;
export const historyKey = (team: string) => 'syncHistory:' + team;
export const archiveKey = (team: string, id: string) => 'syncRecovery:' + team + ':' + id;
export const canResolve = (user: Scope) => user.role === 'owner' || user.role === 'admin';

export async function readBox(team: string, user?: Scope | null): Promise<SyncOutbox> {
  const box = await idbGet<SyncOutbox>(outboxKey(team), true);
  return box ?? { deviceId: crypto.randomUUID(), userId: user?.id, role: user?.role, operations: [] };
}

export function cleanBox(box: SyncOutbox, user?: Scope | null): SyncOutbox {
  return { deviceId: box.deviceId, userId: user?.id ?? box.userId, role: user?.role ?? box.role, operations: [] };
}

export function appendOperation(box: SyncOutbox, baseVersion: number | null, operation: OperationRef = { kind: 'snapshot' }): SyncOutbox {
  const previous = box.operations.at(-1);
  const id = crypto.randomUUID();
  return {
    ...box,
    operations: [...box.operations, {
      id, ...operation, baseVersion, attempts: 0, createdAt: new Date().toISOString(),
      dependsOn: previous ? [previous.id] : [], reason: box.conflict ? 'conflict' : 'pending',
    }],
  };
}

// Compare the JSON that Supabase can actually store, including array order.
// jsonb can reorder object keys and JSON drops undefined object properties.
export function sameContent(left: unknown, right: unknown): boolean {
  if (left === right) return true;
  const canonical = (input: unknown) => JSON.stringify(input, (_, value) =>
    value && typeof value === 'object' && !Array.isArray(value)
      ? Object.fromEntries(Object.keys(value).sort().map(key => [key, value[key]]))
      : value);
  return canonical(left) === canonical(right);
}

export interface SyncArchive {
  id: string;
  team: string;
  actor: string;
  createdAt: string;
  strategy: Strategy | 'restore';
  local: AppState;
  cloud: AppState;
  base: AppState | null;
  version: number;
  outbox: SyncOutbox;
  note: string;
}
export type Decision = Pick<SyncArchive, 'id' | 'actor' | 'createdAt' | 'strategy' | 'version' | 'note'> & {
  appliedVersion?: number;
  corrections?: Array<{ from: string; to: string }>;
};
export async function history(team: string) {
  return await idbGet<Decision[]>(historyKey(team), true) ?? [];
}

export async function archiveCopies(input: Omit<SyncArchive, 'id' | 'createdAt'>) {
  const id = crypto.randomUUID();
  const record = { ...input, id, createdAt: new Date().toISOString() };
  const { team, actor, createdAt, strategy, version, note } = record;
  const key = archiveKey(team, id);
  const decisions = [...await history(team), { id, actor, createdAt, strategy, version, note }];
  await idbSetMany([[key, record], [historyKey(team), decisions]], true);
  const stored = await idbGet<SyncArchive>(key, true);
  if (!stored || !sameContent(stored, record)) throw Error('Recovery copy verification failed');
  return record;
}
