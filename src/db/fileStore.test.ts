import { beforeEach, describe, expect, it, vi } from 'vitest';
import { getDefaultState } from '@/db';

const idbStore = new Map<string, unknown>();
let currentUserMock: { id: string; teamId?: string } | null = null;
let supabaseHandler: {
  selectResult: { data: unknown; error: unknown };
  updateResult: { data: unknown; error: unknown };
  conflictCheckResult: { data: unknown; error: unknown };
} = {
  selectResult: { data: null, error: null },
  updateResult: { data: { version: 2 }, error: null },
  conflictCheckResult: { data: null, error: null },
};

vi.mock('./idb', () => ({
  idbGet: vi.fn(async (key: string) => idbStore.get(key)),
  idbSetMany: vi.fn(async (entries: Array<[string, unknown]>) => {
    for (const [k, v] of entries) idbStore.set(k, v);
  }),
  idbDeleteMany: vi.fn(async (keys: string[]) => {
    for (const k of keys) idbStore.delete(k);
  }),
}));

vi.mock('@/services/auth', () => ({
  getCurrentUser: vi.fn(async () => currentUserMock),
}));

vi.mock('@/services/supabase', () => ({
  supabase: {
    from: vi.fn(() => {
      let mode: 'select' | 'update' = 'select';
      let hasVersionFilter = false;
      const chain: Record<string, unknown> = {
        select: vi.fn(() => chain),
        update: vi.fn(() => {
          mode = 'update';
          return chain;
        }),
        eq: vi.fn((col: string) => {
          if (col === 'version') hasVersionFilter = true;
          return chain;
        }),
        single: vi.fn(async () => supabaseHandler.selectResult),
        maybeSingle: vi.fn(async () => {
          if (mode === 'update') return supabaseHandler.updateResult;
          if (!hasVersionFilter) return supabaseHandler.conflictCheckResult;
          return supabaseHandler.selectResult;
        }),
      };
      return chain;
    }),
  },
}));

import {
  applyRemoteStateToCache,
  forceSync,
  getActiveTeamId,
  getFileCache,
  getKnownRemoteVersion,
  loadFromFile,
  resetFileStoreSession,
  saveToFile,
} from './fileStore';

describe('fileStore tenant isolation & versioned sync', () => {
  beforeEach(() => {
    idbStore.clear();
    resetFileStoreSession();
    currentUserMock = null;
    supabaseHandler = {
      selectResult: { data: null, error: null },
      updateResult: { data: { version: 2 }, error: null },
      conflictCheckResult: { data: null, error: null },
    };
  });

  it('scopes IDB keys by tenant and resets session without leaking or dropping data', async () => {
    const stateA = { ...getDefaultState(), company: { ...getDefaultState().company, name: 'Tenant A' } };
    const stateB = { ...getDefaultState(), company: { ...getDefaultState().company, name: 'Tenant B' } };

    currentUserMock = { id: 'u1', teamId: 'team-a' };
    supabaseHandler.selectResult = { data: { state_json: stateA, version: 3 }, error: null };
    const loadedA = await loadFromFile('team-a');
    expect(loadedA?.company.name).toBe('Tenant A');
    expect(getActiveTeamId()).toBe('team-a');
    expect(getKnownRemoteVersion()).toBe(3);

    resetFileStoreSession();
    expect(getFileCache()).toBeNull();
    expect(getActiveTeamId()).toBeNull();
    expect(getKnownRemoteVersion()).toBeNull();

    currentUserMock = { id: 'u2', teamId: 'team-b' };
    supabaseHandler.selectResult = { data: { state_json: stateB, version: 5 }, error: null };
    const loadedB = await loadFromFile('team-b');
    expect(loadedB?.company.name).toBe('Tenant B');
    expect((idbStore.get('state:team-a') as typeof stateA).company.name).toBe('Tenant A');
    expect((idbStore.get('state:team-b') as typeof stateB).company.name).toBe('Tenant B');

    await saveToFile(stateA, 'team-a');
    expect(getFileCache()?.company.name).toBe('Tenant A');
  });

  it('detects optimistic lock conflicts on forceSync and preserves local pending flag', async () => {
    const stateA = { ...getDefaultState(), company: { ...getDefaultState().company, name: 'Local Dirty' } };
    currentUserMock = { id: 'u1', teamId: 'team-a' };
    await applyRemoteStateToCache('team-a', stateA, 3);
    idbStore.set('hasPendingSync:team-a', true);

    supabaseHandler.updateResult = { data: null, error: null };
    supabaseHandler.conflictCheckResult = { data: { version: 4 }, error: null };

    const synced = await forceSync();
    expect(synced).toBe(false);
    expect(idbStore.get('hasPendingSync:team-a')).toBe(true);
  });
});
