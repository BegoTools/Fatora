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
        insert: vi.fn(async () => ({ data: null, error: null })),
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
  awaitLatestCloudSync,
  clearTenantLocalCache,
  forceSync,
  getActiveTeamId,
  getFileCache,
  getKnownRemoteVersion,
  getSyncStatus,
  loadFromFile,
  pullLatestFromCloud,
  resetFileStoreSession,
  resolveTenantSyncConflict,
  saveStateNow,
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

  it('auto-heals spurious dirty flag when local matches syncedHash and remote version advanced', async () => {
    const baseState = { ...getDefaultState(), company: { ...getDefaultState().company, name: 'Old Co' } };
    const cloudState = {
      ...getDefaultState(),
      company: { ...getDefaultState().company, name: 'AZ PHARM' },
      items: [{
        id: 'item-1', name: 'Paracetamol', nameAr: 'باراسيتامول', barcode: '123',
        categoryId: 'cat-1', unit: 'box', purchasePrice: 3, salePrice: 5,
        stockQuantity: 10, minStockLevel: 2, createdAt: '2026-12-04T00:00:00.000Z', updatedAt: '2026-12-04T00:00:00.000Z',
      }],
    };

    currentUserMock = { id: 'u1', teamId: 'team-a' };
    await applyRemoteStateToCache('team-a', baseState, 1);
    idbStore.set('hasPendingSync:team-a', true);
    resetFileStoreSession();

    supabaseHandler.selectResult = { data: { state_json: cloudState, version: 41 }, error: null };
    const loaded = await loadFromFile('team-a');

    expect(loaded?.company.name).toBe('AZ PHARM');
    expect(loaded?.items).toHaveLength(1);
    expect(idbStore.get('hasPendingSync:team-a')).toBe(false);
    expect(getKnownRemoteVersion()).toBe(41);
    expect(getSyncStatus()).toBe('success');
  });

  it('auto-heals abandoned empty local state when cloud has populated newer data (no syncedHash)', async () => {
    const emptyLocal = getDefaultState();
    const cloudState = {
      ...getDefaultState(),
      company: { ...getDefaultState().company, name: 'AZ PHARM' },
      items: [{
        id: 'item-1', name: 'Vitamin C', nameAr: 'فيتامين سي', barcode: '456',
        categoryId: 'cat-1', unit: 'box', purchasePrice: 1, salePrice: 2,
        stockQuantity: 50, minStockLevel: 5, createdAt: '2026-12-04T00:00:00.000Z', updatedAt: '2026-12-04T00:00:00.000Z',
      }],
    };

    currentUserMock = { id: 'u1', teamId: 'team-a' };
    idbStore.set('state:team-a', emptyLocal);
    idbStore.set('hasPendingSync:team-a', true);
    idbStore.set('stateVersion:team-a', 1);

    supabaseHandler.selectResult = { data: { state_json: cloudState, version: 41 }, error: null };
    const loaded = await loadFromFile('team-a');

    expect(loaded?.company.name).toBe('AZ PHARM');
    expect(loaded?.items).toHaveLength(1);
    expect(idbStore.get('hasPendingSync:team-a')).toBe(false);
    expect(getKnownRemoteVersion()).toBe(41);
    expect(getSyncStatus()).toBe('success');
  });

  it('surfaces conflict when non-empty local data diverges from advanced remote, and resolves via accept_cloud', async () => {
    const localDivergent = {
      ...getDefaultState(),
      company: { ...getDefaultState().company, name: 'Local Store' },
      items: [{
        id: 'item-local', name: 'Local Item', nameAr: 'صنف محلي', barcode: '999',
        categoryId: 'cat-1', unit: 'pcs', purchasePrice: 5, salePrice: 10,
        stockQuantity: 3, minStockLevel: 1, createdAt: '2026-12-04T00:00:00.000Z', updatedAt: '2026-12-04T00:00:00.000Z',
      }],
    };
    const cloudState = {
      ...getDefaultState(),
      company: { ...getDefaultState().company, name: 'AZ PHARM' },
      items: [{
        id: 'item-cloud', name: 'Cloud Item', nameAr: 'صنف سحابي', barcode: '888',
        categoryId: 'cat-1', unit: 'pcs', purchasePrice: 8, salePrice: 15,
        stockQuantity: 20, minStockLevel: 2, createdAt: '2026-12-04T00:00:00.000Z', updatedAt: '2026-12-04T00:00:00.000Z',
      }],
    };

    currentUserMock = { id: 'u1', teamId: 'team-a' };
    idbStore.set('state:team-a', localDivergent);
    idbStore.set('hasPendingSync:team-a', true);
    idbStore.set('stateVersion:team-a', 5);

    supabaseHandler.selectResult = { data: { state_json: cloudState, version: 12 }, error: null };
    const loaded = await loadFromFile('team-a');

    expect(loaded?.company.name).toBe('Local Store');
    expect(getSyncStatus()).toBe('conflict');

    const resolved = await resolveTenantSyncConflict('accept_cloud');
    expect(resolved.ok).toBe(true);
    expect(resolved.state?.company.name).toBe('AZ PHARM');
    expect(getSyncStatus()).toBe('success');
    expect(getKnownRemoteVersion()).toBe(12);
    expect(idbStore.get('hasPendingSync:team-a')).toBe(false);
  });

  it('pullLatestFromCloud fetches newer cloud version and updates local cache', async () => {
    const initial = { ...getDefaultState(), company: { ...getDefaultState().company, name: 'Initial' } };
    const newerCloud = {
      ...getDefaultState(),
      company: { ...getDefaultState().company, name: 'AZ PHARM Updated' },
    };

    currentUserMock = { id: 'u1', teamId: 'team-a' };
    await applyRemoteStateToCache('team-a', initial, 10);

    supabaseHandler.selectResult = { data: { state_json: newerCloud, version: 15 }, error: null };
    const res = await pullLatestFromCloud('team-a');

    expect(res.status).toBe('updated');
    if (res.status === 'updated') {
      expect(res.state.company.name).toBe('AZ PHARM Updated');
    }
    expect(getKnownRemoteVersion()).toBe(15);
    expect(getFileCache()?.company.name).toBe('AZ PHARM Updated');
  });

  it('serializes overlapping saveToFile and saveStateNow calls without spurious conflicts (H1/M1)', async () => {
    const base = { ...getDefaultState(), company: { ...getDefaultState().company, name: 'Base Co' } };
    const edited = { ...base, company: { ...base.company, name: 'Treasury Updated Co' } };

    currentUserMock = { id: 'u1', teamId: 'team-a' };
    await applyRemoteStateToCache('team-a', base, 10);
    supabaseHandler.updateResult = { data: { version: 11 }, error: null };

    // Fire debounced-equivalent save and immediate saveStateNow back-to-back
    const p1 = saveToFile(edited, 'team-a');
    const p2 = saveStateNow(edited, 'team-a');
    await Promise.all([p1, p2]);
    const settled = await awaitLatestCloudSync();

    expect(settled.cloudOk).toBe(true);
    expect(settled.conflict).toBe(false);
    expect(getSyncStatus()).toBe('success');
    expect(getKnownRemoteVersion()).toBe(11);
    expect(idbStore.get('hasPendingSync:team-a')).toBe(false);
  });

  it('clearTenantLocalCache clears only the specified tenant keys on logout (L8)', async () => {
    const stateA = { ...getDefaultState(), company: { ...getDefaultState().company, name: 'Tenant A' } };
    const stateB = { ...getDefaultState(), company: { ...getDefaultState().company, name: 'Tenant B' } };

    idbStore.set('state:team-a', stateA);
    idbStore.set('stateVersion:team-a', 7);
    idbStore.set('syncedHash:team-a', 'hash-a');
    idbStore.set('hasPendingSync:team-a', false);
    idbStore.set('state:team-b', stateB);

    await clearTenantLocalCache('team-a');

    expect(idbStore.has('state:team-a')).toBe(false);
    expect(idbStore.has('stateVersion:team-a')).toBe(false);
    expect(idbStore.has('syncedHash:team-a')).toBe(false);
    expect(idbStore.has('hasPendingSync:team-a')).toBe(false);
    expect((idbStore.get('state:team-b') as typeof stateB)?.company.name).toBe('Tenant B');
  });
});
