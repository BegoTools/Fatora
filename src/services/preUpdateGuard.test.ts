import { beforeEach, describe, expect, it } from 'vitest';
import {
  clearPreUpdatePosDraft,
  readPreUpdatePosDraft,
  readSuspendedSales,
  savePreUpdatePosDraft,
  writeSuspendedSales,
  type PreUpdatePosDraft,
} from '@/components/pos/posSession';
import {
  registerPreUpdateWorkProvider,
  runPreUpdateSafetyGate,
} from './preUpdateGuard';
import { getDefaultState, migrate } from '@/db';

class MemoryStorage {
  private values = new Map<string, string>();
  failWrites = false;
  getItem(key: string) {
    return this.values.get(key) ?? null;
  }
  setItem(key: string, value: string) {
    if (this.failWrites) throw new Error('Simulated disk full');
    this.values.set(key, value);
  }
  removeItem(key: string) {
    this.values.delete(key);
  }
}

describe('Phase 1 W2/W3 pre-update open-work protection & durable save gate', () => {
  let idbMap: Map<string, unknown>;
  let storage: MemoryStorage;

  beforeEach(() => {
    idbMap = new Map<string, unknown>();
    storage = new MemoryStorage();
  });

  it('persists and restores all POS draft fields scoped by tenant & user without posting invoice (W3)', async () => {
    const draft: PreUpdatePosDraft = {
      id: 'preupd-1',
      savedAt: '2026-12-03T10:15:00.000Z',
      teamId: 'team-alpha',
      userId: 'cashier-1',
      customerId: 'cust-99',
      lines: [
        { itemId: 'item-1', quantity: 3, unitPrice: 45.5, discount: 5 },
        { itemId: 'item-2', quantity: 1.5, unitPrice: 20, discount: 0 },
      ],
      extraCharges: [{ id: 'ec-1', description: 'Delivery', amount: 15 }],
      paymentMethod: 'card',
      amountPaid: '120',
      splitTenders: [
        { method: 'cash', amount: 20 },
        { method: 'card', amount: 100 },
        { method: 'wallet', amount: 0 },
        { method: 'credit', amount: 0 },
      ],
      editingInvoiceId: null,
      collectTargetInvoiceId: 'inv-42',
      collectAmount: '25',
    };

    const writeIdb = async (k: string, v: unknown) => {
      idbMap.set(k, structuredClone(v));
    };
    const readIdb = async <T>(k: string) => (idbMap.get(k) as T | undefined) ?? null;
    const deleteIdb = async (k: string) => {
      idbMap.delete(k);
    };

    const saveRes = await savePreUpdatePosDraft(draft, { storage, writeIdb, readIdb });
    expect(saveRes).toEqual({ ok: true });

    // Scoped isolation: another cashier or tenant does not receive cashier-1's draft
    const otherUser = await readPreUpdatePosDraft(
      { teamId: 'team-alpha', userId: 'cashier-2' },
      { storage, readIdb },
    );
    expect(otherUser).toBeNull();

    const restored = await readPreUpdatePosDraft(
      { teamId: 'team-alpha', userId: 'cashier-1' },
      { storage, readIdb },
    );
    expect(restored).toEqual(draft);

    await clearPreUpdatePosDraft({ teamId: 'team-alpha', userId: 'cashier-1' }, { storage, deleteIdb });
    const afterClear = await readPreUpdatePosDraft(
      { teamId: 'team-alpha', userId: 'cashier-1' },
      { storage, readIdb },
    );
    expect(afterClear).toBeNull();
  });

  it('aborts update safety gate on storage failure so active work stays in place and postponable (W3)', async () => {
    const unregister = registerPreUpdateWorkProvider('test-pos', {
      inspect: () => ({
        hasOpenWork: true,
        hasActiveCart: true,
        hasUnsavedForm: false,
        hasPendingCollection: false,
        checkoutBusy: false,
      }),
      saveDraft: async () => ({ ok: false, errorCode: 'durable_save_failed' }),
    });

    try {
      const gate = await runPreUpdateSafetyGate({
        flushAppState: async () => ({ ok: true, pendingCloudSync: false, verifiedAt: new Date().toISOString() }),
      });
      expect(gate).toEqual({ ok: false, stage: 'draft_save', errorCode: 'durable_save_failed' });
    } finally {
      unregister();
    }
  });

  it('blocks update install when durable state flush fails and succeeds while preserving pending cloud sync flag (W3)', async () => {
    const unregister = registerPreUpdateWorkProvider('test-pos-ok', {
      inspect: () => ({
        hasOpenWork: true,
        hasActiveCart: true,
        hasUnsavedForm: false,
        hasPendingCollection: false,
        checkoutBusy: false,
      }),
      saveDraft: async () => ({ ok: true, savedDraftId: 'draft-1' }),
    });

    try {
      const failedStateGate = await runPreUpdateSafetyGate({
        flushAppState: async () => ({ ok: false, errorCode: 'durable_save_failed' }),
      });
      expect(failedStateGate).toEqual({ ok: false, stage: 'durable_state', errorCode: 'durable_save_failed' });

      const verifiedAt = '2026-12-03T10:20:00.000Z';
      const passedGate = await runPreUpdateSafetyGate({
        flushAppState: async () => ({ ok: true, pendingCloudSync: true, verifiedAt }),
      });
      expect(passedGate).toEqual({
        ok: true,
        savedDraftIds: ['draft-1'],
        pendingCloudSync: true,
        verifiedAt,
      });
    } finally {
      unregister();
    }
  });

  it('reads legacy v1 suspended sales after baseline upgrade and preserves balances/document totals across migrate (W2)', () => {
    // Legacy 1.0.0 carts remain readable locally without assigning them to another company.
    writeSuspendedSales(storage, [
      {
        id: 'legacy-1',
        savedAt: '2026-12-01T00:00:00Z',
        customerId: 'c1',
        lines: [{ itemId: 'i1', quantity: 2, unitPrice: 50, discount: 0 }],
        extraCharges: [],
        paymentMethod: 'cash',
        amountPaid: '100',
      },
    ]);
    expect(readSuspendedSales(storage, { teamId: 'team-1', userId: 'u1' })).toEqual([]);
    const migratedSuspended = readSuspendedSales(storage, { userId: 'u1' });
    expect(migratedSuspended).toHaveLength(1);
    expect(migratedSuspended[0].id).toBe('legacy-1');

    // Business state parity check across version migration
    const base = getDefaultState();
    base.customers = [
      {
        id: 'c1',
        name: 'Customer One',
        nameAr: 'عميل ١',
        phone: '0100',
        email: '',
        address: '',
        creditLimit: 5000,
        balance: 250.75,
        isActive: true,
        createdAt: '2026-12-01T00:00:00Z',
      },
    ];
    base.salesInvoices = [
      {
        id: 's1',
        invoiceNumber: 'INV-00001',
        customerId: 'c1',
        customerName: 'Customer One',
        items: [{ itemId: 'i1', itemName: 'Item', quantity: 2, unitPrice: 125.375, discount: 0, total: 250.75 }],
        subtotal: 250.75,
        discount: 0,
        total: 250.75,
        paid: 0,
        remaining: 250.75,
        paymentMethod: 'credit',
        paymentStatus: 'credit',
        notes: '',
        extraCharges: [],
        createdAt: '2026-12-01T00:00:00Z',
        createdBy: 'Cashier',
      },
    ];

    const afterUpgrade = migrate(base);
    expect(afterUpgrade.customers[0].balance).toBe(250.75);
    expect(afterUpgrade.salesInvoices).toHaveLength(1);
    expect(afterUpgrade.salesInvoices[0].total).toBe(250.75);
  });
});
