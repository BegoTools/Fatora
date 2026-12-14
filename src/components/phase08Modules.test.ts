import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';
import {
  clearModalStack,
  getOpenModalCount,
  isTopModal,
  pushModal,
  removeModal,
} from '@/components/ui/modalStack';
import { canTriggerAdvanceRepay, canTriggerPayrollPay } from '@/services/hrGuards';

const PHASE08_MIGRATED_FILES = [
  'src/components/ui/modalStack.ts',
  'src/components/ui/ModalShell.tsx',
  'src/components/ui/alert.tsx',
  'src/components/ui/StateFeedback.tsx',
  'src/components/ui/table.tsx',
  'src/components/Layout.tsx',
  'src/pages/Returns.tsx',
  'src/pages/Exchange.tsx',
  'src/pages/Inventory.tsx',
  'src/components/inventory/WarehousePermissionsCard.tsx',
  'src/components/inventory/InventoryWarehousesTab.tsx',
  'src/components/inventory/InventoryTransfersTab.tsx',
  'src/components/inventory/InventoryCountsTab.tsx',
  'src/components/inventory/InventoryCatalogTab.tsx',
  'src/components/inventory/InventoryModals.tsx',
  'src/pages/Purchases.tsx',
  'src/pages/Customers.tsx',
  'src/pages/Treasury.tsx',
  'src/pages/Expenses.tsx',
  'src/components/cashAudit/CashAuditModal.tsx',
  'src/pages/Reports.tsx',
  'src/components/maintenance/MaintenanceView.tsx',
  'src/pages/HR.tsx',
  'src/services/hrGuards.ts',
  'src/pages/Settings.tsx',
  'src/components/settings/LicenseSettings.tsx',
  'src/components/settings/CloudSyncSettings.tsx',
  'src/components/settings/PlatformAdminAIPanel.tsx',
  'src/components/database/DatabaseMaintenanceModal.tsx',
  'src/components/sectors/SectorProfileModal.tsx',
  'src/pages/Support.tsx',
  'src/components/ai/AIChat.tsx',
  'src/components/ai/PageAIInput.tsx',
  'src/components/einvoice/SimulatedEInvoiceModal.tsx',
];

describe('Phase 08 modalStack', () => {
  beforeEach(() => {
    clearModalStack();
  });

  it('tracks open count and LIFO top-modal ownership across nested modals', () => {
    expect(getOpenModalCount()).toBe(0);

    pushModal('po-modal');
    expect(getOpenModalCount()).toBe(1);
    expect(isTopModal('po-modal')).toBe(true);

    pushModal('nested-supplier-modal');
    expect(getOpenModalCount()).toBe(2);
    expect(isTopModal('po-modal')).toBe(false);
    expect(isTopModal('nested-supplier-modal')).toBe(true);

    removeModal('nested-supplier-modal');
    expect(getOpenModalCount()).toBe(1);
    expect(isTopModal('po-modal')).toBe(true);

    removeModal('po-modal');
    expect(getOpenModalCount()).toBe(0);
  });

  it('avoids duplicate entries when the same modal ID is pushed twice', () => {
    pushModal('m1');
    pushModal('m2');
    pushModal('m1');

    expect(getOpenModalCount()).toBe(2);
    expect(isTopModal('m1')).toBe(true);
    expect(isTopModal('m2')).toBe(false);
  });
});

describe('Phase 08 HR payout & RBAC guards', () => {
  it('permits payroll payout only for authorized editors with approved un-locked records', () => {
    const busy = new Set<string>(['pay-busy']);

    expect(canTriggerPayrollPay(false, 'approved', new Set(), 'pay-1')).toBe(false);
    expect(canTriggerPayrollPay(true, 'draft', new Set(), 'pay-1')).toBe(false);
    expect(canTriggerPayrollPay(true, 'paid', new Set(), 'pay-1')).toBe(false);
    expect(canTriggerPayrollPay(true, 'approved', busy, 'pay-busy')).toBe(false);
    expect(canTriggerPayrollPay(true, 'approved', busy, 'pay-1')).toBe(true);
  });

  it('permits advance repayment only for authorized editors with open non-locked advances', () => {
    const busy = new Set<string>(['adv-busy']);

    expect(canTriggerAdvanceRepay(false, 'pending', new Set(), 'adv-1')).toBe(false);
    expect(canTriggerAdvanceRepay(true, 'repaid', new Set(), 'adv-1')).toBe(false);
    expect(canTriggerAdvanceRepay(true, 'partial', busy, 'adv-busy')).toBe(false);
    expect(canTriggerAdvanceRepay(true, 'pending', busy, 'adv-1')).toBe(true);
    expect(canTriggerAdvanceRepay(true, 'partial', busy, 'adv-1')).toBe(true);
  });
});

describe('Phase 08 static layout & token hygiene', () => {
  for (const relPath of PHASE08_MIGRATED_FILES) {
    it(`${relPath} avoids legacy RTL overrides and broken hex opacity classes`, () => {
      const content = readFileSync(resolve(process.cwd(), relPath), 'utf8');

      expect(content).not.toMatch(/\bflex-row-reverse\b/);
      expect(content).not.toMatch(/isRTL\s*\?\s*['"]text-(?:right|left)['"]\s*:\s*['"]text-(?:left|right)['"]/);
      expect(content).not.toMatch(/\bdir-rtl\b/);
      expect(content).not.toMatch(/bg-(?:error-container|surface-container|surface-container-low)\/\d+/);
    });
  }

  it('LicenseSettings and SimulatedEInvoiceModal use dark-safe card surfaces instead of bg-white', () => {
    const licenseSrc = readFileSync(resolve(process.cwd(), 'src/components/settings/LicenseSettings.tsx'), 'utf8');
    const einvoiceSrc = readFileSync(resolve(process.cwd(), 'src/components/einvoice/SimulatedEInvoiceModal.tsx'), 'utf8');

    expect(licenseSrc).not.toMatch(/\bbg-white\b/);
    expect(einvoiceSrc).not.toMatch(/\bbg-white\b/);
  });
});
