import { describe, it, expect, vi } from 'vitest';
import { executeActionPlan, executeAction } from '@/services/ai/actions';
import { getDefaultState } from '@/db';
import { AI_PERMISSIONS } from '@/types/ai';
import type { AppState } from '@/types';

describe('executeActionPlan', () => {
  function buildContext(): AppState {
    return getDefaultState();
  }

  it('executes a single NAVIGATE action', () => {
    const dispatch = vi.fn();
    const ctx = buildContext();
    const result = executeActionPlan(
      [{ type: 'NAVIGATE', data: { module: 'sales' }, message: 'go', messageAr: 'اذهب' }],
      dispatch,
      ctx,
    );
    expect(result.results).toHaveLength(1);
    expect(result.results[0].success).toBe(true);
    expect(result.navigate).toBe('sales');
    expect(dispatch).not.toHaveBeenCalled();
  });

  it('executes ADD_ITEM, resolves categoryName, and pushes into working items context', () => {
    const dispatch = vi.fn();
    const ctx = buildContext();
    ctx.categories = [
      { id: 'cat-drinks', name: 'Drinks', nameAr: 'مشروبات', parentId: null, color: '#000000', createdAt: new Date().toISOString() },
    ];
    const result = executeActionPlan(
      [
        {
          type: 'ADD_ITEM',
          data: { name: 'Pen', nameAr: 'قلم', categoryName: 'مشروبات', salePrice: 5, purchasePrice: 3 },
          message: 'add',
          messageAr: 'اضف',
        },
      ],
      dispatch,
      ctx,
    );
    expect(result.results[0].success).toBe(true);
    expect(dispatch).toHaveBeenCalledTimes(1);
    expect(dispatch.mock.calls[0][0].type).toBe('ADD_ITEM');
    expect(dispatch.mock.calls[0][0].payload.name).toBe('Pen');
    expect(dispatch.mock.calls[0][0].payload.categoryId).toBe('cat-drinks');
  });

  it('chains CREATE_PURCHASE after adding item, creating item if missing', () => {
    const dispatch = vi.fn();
    const ctx = buildContext();
    const result = executeActionPlan(
      [
        {
          type: 'CREATE_PURCHASE',
          data: {
            supplierName: 'مورد نقدي',
            items: [{ name: 'Phone', nameAr: 'تليفون', unit: 'piece', quantity: 50, purchasePrice: 10, salePrice: 12 }],
          },
          message: 'purchase',
          messageAr: 'شراء',
        },
      ],
      dispatch,
      ctx,
    );
    expect(result.results[0].success).toBe(true);
    const types = dispatch.mock.calls.map(c => c[0].type);
    expect(types).toContain('ADD_ITEM');
    expect(types).toContain('ADD_PURCHASE');
  });

  it('blocks UPDATE_ITEM and excludes it from all role AI_PERMISSIONS', () => {
    const dispatch = vi.fn();
    const ctx = buildContext();
    const r = executeAction(
      { type: 'UPDATE_ITEM' as never, data: { id: 'item-1', salePrice: 999 }, message: '', messageAr: '' },
      dispatch,
      ctx,
    );
    expect(r.success).toBe(false);
    expect(r.message).toContain('disabled for security');
    expect(dispatch).not.toHaveBeenCalled();

    for (const perms of Object.values(AI_PERMISSIONS)) {
      expect(perms as string[]).not.toContain('UPDATE_ITEM');
    }
  });

  it('executes real GENERATE_REPORT for sales, inventory, and customer_debts', () => {
    const dispatch = vi.fn();
    const ctx = buildContext();
    ctx.items = [
      {
        id: 'item-1',
        barcode: '111',
        barcodes: [],
        subUnits: [],
        name: 'Coffee',
        nameAr: 'قهوة',
        categoryId: '',
        unit: 'piece',
        purchasePrice: 20,
        salePrice: 35,
        wholesalePrice: 30,
        stockQuantity: 10,
        minStockLevel: 2,
        description: '',
        isActive: true,
        createdAt: new Date().toISOString(),
      },
    ];
    ctx.customers = [
      {
        id: 'cust-1',
        name: 'Ali',
        nameAr: 'علي',
        phone: '0100',
        email: '',
        address: '',
        creditLimit: 1000,
        balance: 250,
        isActive: true,
        createdAt: new Date().toISOString(),
      },
    ];
    ctx.salesInvoices = [
      {
        id: 'sale-1',
        invoiceNumber: 'INV-1',
        customerId: 'cust-1',
        customerName: 'علي',
        items: [{ itemId: 'item-1', itemName: 'قهوة', quantity: 2, unitPrice: 35, discount: 0, total: 70 }],
        subtotal: 70,
        discount: 0,
        total: 70,
        paid: 50,
        remaining: 20,
        paymentMethod: 'cash',
        paymentStatus: 'partial',
        lifecycleStatus: 'posted',
        notes: '',
        extraCharges: [],
        createdAt: new Date().toISOString(),
        createdBy: 'owner',
      },
    ];

    const salesRes = executeAction(
      { type: 'GENERATE_REPORT', data: { reportType: 'sales' }, message: 'sales', messageAr: 'مبيعات' },
      dispatch,
      ctx,
    );
    expect(salesRes.success).toBe(true);
    expect(salesRes.message).toContain('70');

    const invRes = executeAction(
      { type: 'GENERATE_REPORT', data: { reportType: 'inventory' }, message: 'inv', messageAr: 'مخزون' },
      dispatch,
      ctx,
    );
    expect(invRes.success).toBe(true);
    expect(invRes.message).toContain('200');

    const debtRes = executeAction(
      { type: 'GENERATE_REPORT', data: { reportType: 'customer_debts' }, message: 'debt', messageAr: 'ديون' },
      dispatch,
      ctx,
    );
    expect(debtRes.success).toBe(true);
    expect(debtRes.message).toContain('250');
  });

  it('returns failure for unknown action type', () => {
    const dispatch = vi.fn();
    const ctx = buildContext();
    const r = executeAction(
      { type: 'BOGUS' as never, data: {}, message: '', messageAr: '' },
      dispatch,
      ctx,
    );
    expect(r.success).toBe(false);
    expect(r.message).toContain('Unknown action type');
  });

  it('CREATE_SALE fails when item not found', () => {
    const dispatch = vi.fn();
    const ctx = buildContext();
    const r = executeAction(
      {
        type: 'CREATE_SALE',
        data: { items: [{ name: 'Nonexistent', quantity: 1 }] },
        message: '',
        messageAr: '',
      },
      dispatch,
      ctx,
    );
    expect(r.success).toBe(false);
    expect(r.message).toContain('not found');
  });
});
