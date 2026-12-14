import { beforeEach, describe, expect, it, vi } from 'vitest';
import { getDefaultState } from '@/db';

const idbStore = new Map<string, unknown>();
let currentUserMock: { id: string; teamId?: string; role?: string; isActive?: boolean } | null = null;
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
  canDiscardTenantCache,
  flushDurableLocalState,
  forceSync,
  getActiveTeamId,
  getFileCache,
  getKnownRemoteVersion,
  inspectTenantSyncConflict,
  readSyncRecovery,
  forceOverwriteTenantState,
  getSyncStatus,
  loadFromFile,
  pullLatestFromCloud,
  resetFileStoreSession,
  resolveTenantSyncConflict,
  saveStateNow,
  saveToFile,
  saveCheckout,
  saveInvoiceDesignWrite,
  getStoreSession,
  setActiveTeamId,
  noteRemoteVersion,
  checkCheckoutVersion,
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

    // A late callback for A must not replace B in memory.
    await saveToFile(stateA, 'team-a');
    expect(getFileCache()?.company.name).toBe('Tenant B');
    expect(getKnownRemoteVersion()).toBe(5);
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

    currentUserMock = { id: 'u1', teamId: 'team-a', role: 'owner', isActive: true };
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

  it('keeps the outbox and removes credentials on offline sign-out', async () => {
    const state = getDefaultState();
    await applyRemoteStateToCache('a', state, 1);
    idbStore.set('gist_token_a', 'synthetic');
    await saveToFile(state, 'a');
    expect(await canDiscardTenantCache('a')).toBe(false);
    await clearTenantLocalCache('a');
    expect(idbStore.has('gist_token_a')).toBe(false);
    expect(idbStore.get('hasPendingSync:a')).toBe(true);
    expect(idbStore.get('state:a')).toEqual(state);
  });

  it('captures queued snapshots separately across rapid user switches', async () => {
    const a = getDefaultState();
    const b = { ...a, company: { ...a.company, name: 'Other team' } };
    await applyRemoteStateToCache('a', a, 2);
    const writeA = saveToFile(a, 'a');
    resetFileStoreSession();
    await applyRemoteStateToCache('b', b, 5);
    await Promise.all([writeA, saveToFile(b, 'b')]);
    expect(idbStore.get('state:a')).toEqual(a);
    expect(idbStore.get('state:b')).toEqual(b);
    expect(getFileCache()).toEqual(b);
    expect(getKnownRemoteVersion()).toBe(5);
  });

  it('does not hydrate cached company records after explicit access denial', async () => {
    currentUserMock = { id: 'u1', teamId: 'a' };
    idbStore.set('state:a', getDefaultState());
    supabaseHandler.selectResult = { data: null, error: { code: '42501', message: 'permission denied' } };
    await expect(loadFromFile('a')).rejects.toThrow('Permission');
  });

  it('fails close verification if storage returns a stale object', async () => {
    const state = getDefaultState();
    await applyRemoteStateToCache('a', state, 1);
    const { idbGet } = await import('./idb');
    vi.mocked(idbGet).mockResolvedValueOnce(false).mockResolvedValueOnce({ stale: true });
    expect((await flushDurableLocalState()).ok).toBe(false);
    expect(await canDiscardTenantCache('a')).toBe(false);
  });

  it('keeps the newest local change when a pull is already waiting for a server response', async () => {
    currentUserMock = { id: 'u', teamId: 'a' };
    const base = getDefaultState();
    const edited = { ...base, company: { ...base.company, name: 'Latest sale' } };
    await applyRemoteStateToCache('a', base, 2);
    const { supabase } = await import('@/services/supabase');
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    const started = new Promise<void>(resolve => {
      vi.mocked(supabase.from).mockImplementationOnce(() => {
        const chain = {
          select: () => chain, eq: () => chain,
          single: async () => { resolve(); await gate; return { data: { state_json: base, version: 3 }, error: null }; },
        };
        return chain as any;
      });
    });
    const pull = pullLatestFromCloud('a');
    await started;
    supabaseHandler.updateResult = { data: null, error: null };
    supabaseHandler.conflictCheckResult = { data: { version: 3 }, error: null };
    const save = saveToFile(edited, 'a');
    release();
    await Promise.all([pull, save]);
    expect(idbStore.get('state:a')).toEqual(edited);
    expect(getFileCache()).toEqual(edited);
    expect(getSyncStatus()).toBe('conflict');
    expect(idbStore.get('hasPendingSync:a')).toBe(true);
  });

  it('keeps the last known snapshot when committing a newer cloud copy fails', async () => {
    const base = getDefaultState();
    await applyRemoteStateToCache('a', base, 3);
    const { idbSetMany } = await import('./idb');
    vi.mocked(idbSetMany).mockRejectedValueOnce(new Error('quota'));
    await expect(applyRemoteStateToCache('a', getDefaultState(), 4)).rejects.toThrow('quota');
    expect(getKnownRemoteVersion()).toBe(3);
    expect(getFileCache()).toBe(base);
  });
});


function checkoutSnapshot(id: string) {
  const state = getDefaultState();
  const invoice = {
    id, invoiceNumber: 'INV-' + id, customerId: null, customerName: 'Walk-in', items: [],
    subtotal: 100, discount: 0, total: 100, paid: 100, remaining: 0, paymentMethod: 'cash',
    paymentStatus: 'paid', notes: '', extraCharges: [], createdAt: '2026-12-13', createdBy: 'A',
  } as const;
  state.salesInvoices.push({ ...invoice, items: [], extraCharges: [] });
  return state;
}

describe('checkout confirmations', () => {
  beforeEach(() => {
    idbStore.clear();
    resetFileStoreSession();
    currentUserMock = null;
  });

  it.each([true, false])('isolates two pending documents when first failure is %s', async firstFails => {
    const { idbSetMany } = await import('./idb');
    const a = checkoutSnapshot('a'), b = checkoutSnapshot('b');
    b.salesInvoices.unshift(...a.salesInvoices);
    const fail = async () => { throw Error('transaction aborted'); };
    const succeed = async (entries: Array<[string, unknown]>) => {
      for (const [key, value] of entries) idbStore.set(key, value);
    };
    vi.mocked(idbSetMany).mockImplementationOnce(firstFails ? fail : succeed).mockImplementationOnce(firstFails ? succeed : fail);
    const one = saveCheckout(a, a.salesInvoices[0], null);
    const two = saveCheckout(b, b.salesInvoices[1], null);
    const [first, second] = await Promise.all([one.local, two.local]);
    expect([first.ok, second.ok]).toEqual([!firstFails, firstFails]);
    expect(first.generation).toBeLessThan(second.generation);
    expect(idbStore.get('state:local')).toEqual(firstFails ? b : a);
    expect([one.invoice.id, two.invoice.id]).toEqual(['a', 'b']);
  });

  it('rejects known stale versions across failed checks and clears the warning on session reset', async () => {
    await applyRemoteStateToCache('a', getDefaultState(), 2);
    noteRemoteVersion('other', 9);
    expect(await checkCheckoutVersion('a')).toBe('unverified');
    noteRemoteVersion('a', 5);
    expect(await checkCheckoutVersion('a')).toBe('stale');
    expect(await checkCheckoutVersion('a')).toBe('stale');
    resetFileStoreSession();
    expect(await checkCheckoutVersion('a')).toBe('session_changed');
    expect(await checkCheckoutVersion(null)).toBe('local');
  });

  it('does not confirm another copy of a document with the same ID', () => {
    const state = checkoutSnapshot('a');
    expect(() => saveCheckout(state, { ...state.salesInvoices[0], paid: 0 }, null)).toThrow('mismatch');
    expect(idbStore.size).toBe(0);
  });

  it('keeps the previous tenant write isolated when sessions switch, even back to the same team', async () => {
    await applyRemoteStateToCache('a', getDefaultState(), 1);
    const state = checkoutSnapshot('a');
    const write = saveCheckout(state, state.salesInvoices[0], 'a');
    resetFileStoreSession();
    setActiveTeamId('a');
    expect((await write.local).ok).toBe(false);
    expect(write.session).not.toBe(getStoreSession());
    expect(idbStore.get('state:a')).toEqual(state);
    expect(idbStore.get('hasPendingSync:a')).toBe(true);
    expect(getFileCache()).toBeNull();
    expect(await write.cloud).toBe('pending');
  });
});

describe('phase 02 · durable sync review', () => {
  const team = 'team-a';
  const owner = { id: 'manager-1', teamId: team, role: 'owner', isActive: true };
  beforeEach(async () => {
    idbStore.clear();
    resetFileStoreSession();
    currentUserMock = owner;
    supabaseHandler.updateResult = { data: { version: 4 }, error: null };
    const base = getDefaultState();
    supabaseHandler.selectResult = { data: { state_json: base, version: 1 }, error: null };
    await loadFromFile(team);
    currentUserMock = null;
  });

  async function diverge() {
    const local = checkoutSnapshot('a');
    local.invoiceDesign.logo = 'custom';
    await saveCheckout(local, local.salesInvoices[0], team).cloud;
    currentUserMock = owner;
    const cloud = checkoutSnapshot('b');
    supabaseHandler.selectResult = { data: { state_json: cloud, version: 3 }, error: null };
    resetFileStoreSession();
    await loadFromFile(team);
    expect(getSyncStatus()).toBe('conflict');
    return { local, cloud };
  }

  it('persists the checkout identity, version and device with the snapshot', async () => {
    const local = checkoutSnapshot('a');
    await saveCheckout(local, local.salesInvoices[0], team).cloud;
    expect(idbStore.get('syncOutbox:team-a')).toMatchObject({
      deviceId: expect.any(String), userId: owner.id,
      operations: [expect.objectContaining({ documentId: 'a', baseVersion: 1, attempts: 0 })],
    });
  });

  it('does not allow a cashier to discard a sale by calling the resolver directly', async () => {
    const { local } = await diverge();
    currentUserMock = { ...owner, role: 'cashier' };
    expect((await resolveTenantSyncConflict('accept_cloud')).ok).toBe(false);
    expect(idbStore.get('state:team-a')).toEqual(local);
  });

  it('keeps both copies and refuses partial replay of a sale plus template edit', async () => {
    const { local, cloud } = await diverge();
    const { registerConflictReplayHandler } = await import('@/services/saleReplay');
    registerConflictReplayHandler((s, sales) => ({ ...s, salesInvoices: [...s.salesInvoices, ...sales] }));
    expect((await resolveTenantSyncConflict('merge_local_sales')).ok).toBe(false);
    expect(idbStore.get('state:team-a')).toEqual(local);
    expect([...idbStore.values()]).toContainEqual(expect.objectContaining({ local, cloud }));
  });

  it('keeps the conflict on restart without a network', async () => {
    const { local } = await diverge();
    resetFileStoreSession();
    supabaseHandler.selectResult = { data: null, error: { message: 'offline' } };
    expect(await loadFromFile(team)).toEqual(local);
    expect(getSyncStatus()).toBe('conflict');
    expect(await canDiscardTenantCache(team)).toBe(false);
  });

  it('denies all three choices on the same document ID with a different amount', async () => {
    const { local } = await diverge();
    const cloud = structuredClone(local);
    cloud.salesInvoices[0].total = 99;
    supabaseHandler.selectResult = { data: { state_json: cloud, version: 3 }, error: null };
    const summary = await inspectTenantSyncConflict();
    expect(summary).toMatchObject({ issue: 'different_content', canAccept: false, canReplace: false });
    for (const method of ['keep_local', 'accept_cloud', 'merge_local_sales'] as const) {
      expect((await resolveTenantSyncConflict(method, summary!, 'Test ID collision')).ok).toBe(false);
    }
    expect(idbStore.get('state:team-a')).toEqual(local);
    expect((await readSyncRecovery())?.record.cloud).toEqual(cloud);
    currentUserMock = { ...owner, role: 'cashier' };
    await expect(readSyncRecovery()).rejects.toThrow('administrator');
  });

  it('requires a fresh review when cloud advances and blocks reset during a conflict', async () => {
    const { local, cloud } = await diverge();
    const preview = await inspectTenantSyncConflict();
    supabaseHandler.selectResult = { data: { state_json: cloud, version: 4 }, error: null };
    expect(await resolveTenantSyncConflict('accept_cloud', preview!, 'test')).toMatchObject({ ok: false, error: 'Review expired' });
    expect((await forceOverwriteTenantState(getDefaultState(), team)).ok).toBe(false);
    expect(idbStore.get('state:team-a')).toEqual(local);
    expect(idbStore.has('syncHistory:team-a')).toBe(false);
  });

  it('preserves every operation and dependency when generic saves are coalesced', async () => {
    const state = getDefaultState();
    await Promise.all([
      saveToFile(state, team, { kind: 'UPDATE_ITEM', documentId: 'item-1' }),
      saveToFile(state, team, { kind: 'UPDATE_INVOICE_DESIGN' }),
    ]);
    const box = idbStore.get('syncOutbox:team-a') as import('./syncLedger').SyncOutbox;
    expect(box.operations.map(op => op.kind)).toEqual(['UPDATE_ITEM', 'UPDATE_INVOICE_DESIGN']);
    expect(box.operations[1].dependsOn).toEqual([box.operations[0].id]);
    expect(box.operations[0].documentId).toBe('item-1');
    resetFileStoreSession();
    currentUserMock = { ...owner, id: 'different-user', role: 'cashier' };
    await expect(loadFromFile(team)).rejects.toThrow('another user');
    expect(getFileCache()).toBeNull();
  });

  it('prevents cloud acceptance when the recovery transaction fails', async () => {
    const local = getDefaultState();
    local.company.name = 'Device';
    await saveToFile(local, team);
    currentUserMock = owner;
    resetFileStoreSession();
    const cloud = getDefaultState();
    supabaseHandler.selectResult = { data: { state_json: cloud, version: 3 }, error: null };
    await loadFromFile(team);
    const { idbSetMany } = await import('./idb');
    vi.mocked(idbSetMany).mockRejectedValueOnce(new Error('quota'));
    expect(await resolveTenantSyncConflict('accept_cloud')).toMatchObject({ ok: false, error: 'quota' });
    expect(idbStore.get('state:team-a')).toEqual(local);
    expect(getSyncStatus()).toBe('conflict');
    expect((await resolveTenantSyncConflict('accept_cloud')).ok).toBe(true);
    expect((await readSyncRecovery())?.record.local).toEqual(local);
    expect(getFileCache()).toEqual(cloud);
  });

  it('rejects a stale resolution if a write arrives while backing up', async () => {
    const { local } = await diverge();
    const edited = structuredClone(local);
    edited.company.name = 'Later edit';
    const { idbSetMany } = await import('./idb');
    let save: Promise<void> | undefined;
    vi.mocked(idbSetMany).mockImplementationOnce(async entries => {
      for (const [key, value] of entries) idbStore.set(key, value);
      save = saveToFile(edited, team);
    });
    expect(await resolveTenantSyncConflict('accept_cloud')).toMatchObject({ ok: false, error: 'Local changes during backup' });
    await save;
    expect(idbStore.get('state:team-a')).toEqual(edited);
    expect(getSyncStatus()).toBe('conflict');
  });

  it('recognizes an acknowledged sale despite jsonb object key order', async () => {
    const local = checkoutSnapshot('a');
    await saveCheckout(local, local.salesInvoices[0], team).cloud;
    currentUserMock = owner;
    const cloud = Object.fromEntries(Object.entries(local).reverse());
    supabaseHandler.selectResult = { data: { state_json: cloud, version: 2 }, error: null };
    resetFileStoreSession();
    await loadFromFile(team);
    expect(getSyncStatus()).toBe('success');
    expect(idbStore.get('syncOutbox:team-a')).toMatchObject({ operations: [] });
    expect(getKnownRemoteVersion()).toBe(2);
  });

  it('keeps a dirty template even when there are no items or invoices', async () => {
    const local = getDefaultState();
    local.invoiceDesign.logo = 'custom';
    await saveToFile(local, team);
    currentUserMock = owner;
    resetFileStoreSession();
    supabaseHandler.selectResult = { data: { state_json: checkoutSnapshot('b'), version: 3 }, error: null };
    expect((await loadFromFile(team))?.invoiceDesign.logo).toBe('custom');
    expect(getSyncStatus()).toBe('conflict');
  });

  it('P02: confirms durable local writeback on saveInvoiceDesignWrite and reverts cache on IDB failure', async () => {
    const initial = getDefaultState();
    await saveToFile(initial, team);

    const updated = structuredClone(initial);
    updated.invoiceDesign = { ...updated.invoiceDesign, version: 2, accentColor: '#006C47' };

    // Simulate IndexedDB write failure — must report local ok: false and NOT overwrite cache
    const { idbSetMany } = await import('./idb');
    vi.mocked(idbSetMany).mockRejectedValueOnce(new Error('disk full'));
    const failedWrite = saveInvoiceDesignWrite(updated, 2, team);
    expect((await failedWrite.local).ok).toBe(false);
    expect(getFileCache()?.invoiceDesign.version).toBe(1);

    // Retry succeeds — verified readback confirms version 2 and records UPDATE_INVOICE_DESIGN in outbox
    const okWrite = saveInvoiceDesignWrite(updated, 2, team);
    expect((await okWrite.local).ok).toBe(true);
    expect(getFileCache()?.invoiceDesign.version).toBe(2);
    expect((idbStore.get('state:team-a') as typeof updated)?.invoiceDesign.accentColor).toBe('#006C47');
    await okWrite.cloud;
  });
});
