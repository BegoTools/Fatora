// ============================================================
// Easy Store ERP - بناء سياق البيانات للذكاء الاصطناعي
// ============================================================
// يجمع هذا الملف بيانات من حالة التطبيق لإرسالها مع طلب AI
// مع احترام صلاحيات المستخدم والفرع النشط ومنع تسريب البيانات الحساسة.
// ============================================================

import type { AppState } from '@/types';
import type { PermissionAction, PermissionModule } from '@/types/permissions';

export interface AIContextScopeOptions {
  can?: (module: PermissionModule, action?: PermissionAction) => boolean;
  branchId?: string;
}

const isPostedDoc = (doc: { lifecycleStatus?: string }) => (doc.lifecycleStatus || 'posted') === 'posted';

// ============================================================
// بناء ملخص للبيانات الحالية لإرساله مع طلب AI
// ============================================================
export function buildAIContext(state: AppState, scope?: AIContextScopeOptions): string {
  const canView = (mod: PermissionModule) => (scope?.can ? scope.can(mod, 'view') : true);
  const branchId = scope?.branchId ?? state.activeBranchId;
  const inBranch = <T extends { branchId?: string }>(row: T) => !branchId || !row.branchId || row.branchId === branchId;

  const lines: string[] = ['## إحصائيات النظام المتاحة حسب صلاحياتك:'];

  if (canView('inventory')) {
    const items = state.items || [];
    const lowStock = items.filter(i => i.stockQuantity > 0 && i.stockQuantity <= i.minStockLevel).length;
    const outOfStock = items.filter(i => i.stockQuantity === 0).length;
    lines.push(`- إجمالي الأصناف: ${items.length}`);
    lines.push(`- أصناف منخفضة المخزون: ${lowStock}`);
    lines.push(`- أصناف نفذت من المخزون: ${outOfStock}`);
  }

  if (canView('customers')) {
    const customers = (state.customers || []).filter(inBranch);
    const totalCustomerDebt = customers.reduce((sum, c) => sum + c.balance, 0);
    lines.push(`- إجمالي العملاء: ${customers.length}`);
    lines.push(`- إجمالي مديونية العملاء: ${totalCustomerDebt.toLocaleString()}`);
  }

  const postedSales = (state.salesInvoices || []).filter(inv => isPostedDoc(inv) && inBranch(inv));
  if (canView('sales')) {
    const totalSales = postedSales.reduce((sum, inv) => sum + inv.total, 0);
    lines.push(`- إجمالي المبيعات المرحلة: ${totalSales.toLocaleString()}`);
  }

  const postedPurchases = (state.purchaseInvoices || []).filter(inv => isPostedDoc(inv) && inBranch(inv));
  if (canView('purchases')) {
    const suppliers = state.suppliers || [];
    const totalPurchases = postedPurchases.reduce((sum, inv) => sum + inv.total, 0);
    const totalSupplierDebt = suppliers.reduce((sum, s) => sum + s.balance, 0);
    lines.push(`- إجمالي الموردين: ${suppliers.length}`);
    lines.push(`- إجمالي المشتريات المرحلة: ${totalPurchases.toLocaleString()}`);
    lines.push(`- إجمالي مديونية الموردين: ${totalSupplierDebt.toLocaleString()}`);
  }

  if (canView('reports')) {
    const itemMap = new Map((state.items || []).map(i => [i.id, i]));
    const totalSales = postedSales.reduce((sum, inv) => sum + inv.total, 0);
    const totalCOGS = postedSales.reduce((sum, inv) => sum + inv.items.reduce((s, li) => {
      const it = itemMap.get(li.itemId);
      const cost = li.unitCost ?? it?.averageCost ?? it?.purchasePrice ?? 0;
      return s + cost * li.quantity;
    }, 0), 0);
    lines.push(`- مجمل ربح المبيعات التقديري: ${(totalSales - totalCOGS).toLocaleString()}`);
  }

  if (canView('sales') && postedSales.length > 0) {
    lines.push('', '## آخر 5 مبيعات (ملخص بدون بيانات شخصية):');
    for (const inv of postedSales.slice(-5)) {
      lines.push(`- ${inv.invoiceNumber}: ${inv.total.toLocaleString()} (${inv.paymentStatus})`);
    }
  }

  if (canView('purchases') && postedPurchases.length > 0) {
    lines.push('', '## آخر 5 مشتريات (ملخص بدون بيانات شخصية):');
    for (const inv of postedPurchases.slice(-5)) {
      lines.push(`- ${inv.invoiceNumber}: ${inv.total.toLocaleString()} (${inv.paymentStatus})`);
    }
  }

  return lines.join('\n').trim();
}
