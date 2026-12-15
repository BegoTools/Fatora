import { describe, expect, it, vi } from 'vitest';
import { createPhase00CompanyState } from '@/test-utils/phase00BaselineHarness';
import { createSignedBackup, restoreSignedBackup } from '@/db/backup';
import { displayLocale } from '@/lib/displayLocale';
import { readWorkbook } from './excel';
import { exportInventoryToExcel } from './exportInventory';
import { exportInventoryReport } from './exportReports';
import { saveFile } from './saveFile';

vi.mock('./saveFile', () => ({ saveFile: vi.fn(async () => true) }));

describe('inventory and backup file round trips', () => {
  it('keeps Arabic month names and Latin digits in dates and amounts', () => {
    const locale = displayLocale(true);
    const date = new Date(2026, 11, 14).toLocaleDateString(locale, { dateStyle: 'long' });
    expect(date).toContain('ديسمبر');
    expect(date).toContain('14');
    expect(date).toContain('2026');
    expect((2850).toLocaleString(locale, { minimumFractionDigits: 2 })).toBe('2,850.00');
  });

  it('reopens inventory and report workbooks with numeric quantities and preserved batch and barcode', async () => {
    const { items, categories } = createPhase00CompanyState({ companyId: 'company-a' });
    items[0].barcode = '000102';
    items[0].batchNumber = 'LOT-018';
    await exportInventoryToExcel({ items, categories, isRTL: true });
    await exportInventoryReport(items);
    const [inventory, report] = await Promise.all(vi.mocked(saveFile).mock.calls.map(async ([blob, name]) => {
      expect(name).toMatch(/\.xlsx$/);
      return readWorkbook(await blob.arrayBuffer());
    }));
    expect(inventory).toHaveLength(items.length);
    expect(inventory[0]).toMatchObject({
      'التشغيلة / Batch #': 'LOT-018', 'الكود / Code': '000102', 'الكمية / Qty': 10,
    });
    expect(inventory[0]['تاريخ الإضافة / Created At']).not.toMatch(/[٠-٩]/);
    expect(report[0]).toMatchObject({ 'اسم الصنف': items[0].nameAr, 'الكمية': 10 });
  });

  it('restores stock, accounts and balances into a separate state', async () => {
    const state = createPhase00CompanyState({ companyId: 'company-a' });
    state.customers[0].balance = 592.80;
    state.treasuryAccounts[0].balance = 123.45;
    const backup = await createSignedBackup(state);
    const restored = await restoreSignedBackup(backup);
    if (!restored.ok) throw new Error(restored.error);
    expect(restored.state).not.toBe(state);
    expect(restored.state).toEqual(JSON.parse(JSON.stringify(state)));
  });
});
