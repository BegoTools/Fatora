import { useTranslation } from 'react-i18next';
import { ClipboardList, X } from 'lucide-react';
import { toast } from 'sonner';
import type { AppState, Item, User } from '@/types';
import {
  inspectStockCountDrift,
  roundStock,
  type StockCount,
  type Warehouse,
  type WarehouseMembership,
} from '@/services/warehouse';
import { Button } from '@/components/ui/button';
import { CodeToken } from '@/components/ui/CodeToken';
import { StatusBadge } from '@/components/ui/StatusBadge';
import { StateFeedback } from '@/components/ui/StateFeedback';
import { ModalShell } from '@/components/ui/ModalShell';
import { WarehousePermissionsCard } from '@/components/inventory/WarehousePermissionsCard';

const inp =
  'w-full px-3 py-2 border border-border rounded-[10px] text-sm focus:outline-none focus:ring-2 focus:ring-primary bg-card text-foreground';

export interface StagedStockCountLine {
  itemId: string;
  expectedQuantity: number;
  countedQuantity: number;
  reason?: string;
}

export type ResolveStockCountSaveResult =
  | { ok: true; lines: StagedStockCountLine[] }
  | { ok: false; reason: 'invalid_qty' | 'missing_qty_for_selected' | 'empty' };

/**
 * Merges an item+qty typed in the Stock Count entry row into staged lines if the user
 * clicks Save Count directly without pressing "+ Add Line" first.
 */
export function resolveStockCountLinesForSave(params: {
  stagedLines: StagedStockCountLine[];
  pendingItemId: string;
  pendingQty: string;
  pendingReason: string;
  getExpectedQuantity: (itemId: string) => number;
}): ResolveStockCountSaveResult {
  const { stagedLines, pendingItemId, pendingQty, pendingReason, getExpectedQuantity } = params;
  let effectiveLines = [...stagedLines];
  if (pendingItemId) {
    if (pendingQty.trim() !== '') {
      const parsedQty = Number(pendingQty);
      if (!Number.isFinite(parsedQty) || parsedQty < 0) {
        return { ok: false, reason: 'invalid_qty' };
      }
      const pendingLine: StagedStockCountLine = {
        itemId: pendingItemId,
        expectedQuantity: getExpectedQuantity(pendingItemId),
        countedQuantity: roundStock(parsedQty),
        reason: pendingReason.trim() || undefined,
      };
      effectiveLines = [...effectiveLines.filter(l => l.itemId !== pendingItemId), pendingLine];
    } else if (effectiveLines.length === 0) {
      return { ok: false, reason: 'missing_qty_for_selected' };
    }
  }
  if (effectiveLines.length === 0) {
    return { ok: false, reason: 'empty' };
  }
  return { ok: true, lines: effectiveLines };
}

interface InventoryCountsTabProps {
  isRTL: boolean;
  canEdit: boolean;
  canManagePermissions: boolean;
  appData: AppState;
  warehouses: Warehouse[];
  items: Item[];
  users: User[];
  warehouseMemberships: WarehouseMembership[];
  stockCounts: StockCount[];
  cntWarehouseId: string;
  cntItemId: string;
  cntQty: string;
  cntReason: string;
  cntLines: { itemId: string; expectedQuantity: number; countedQuantity: number; reason?: string }[];
  cntNotes: string;
  recountingCount: StockCount | null;
  recountQtys: Record<string, string>;
  recountNotes: string;
  onCntWarehouseIdChange: (v: string) => void;
  onCntItemIdChange: (v: string) => void;
  onCntQtyChange: (v: string) => void;
  onCntReasonChange: (v: string) => void;
  onCntNotesChange: (v: string) => void;
  onAddCountLine: () => void;
  onRemoveCountLine: (itemId: string) => void;
  onCreateStockCount: () => void;
  onStockCountAction: (
    countId: string,
    action: 'approve' | 'post' | 'cancel' | 'recount',
    options?: { lines?: Array<{ itemId: string; countedQuantity: number; reason?: string }>; reason?: string; notes?: string },
  ) => void;
  onOpenRecountModal: (cnt: StockCount) => void;
  onCloseRecountModal: () => void;
  onRecountQtyChange: (itemId: string, value: string) => void;
  onRecountNotesChange: (value: string) => void;
  onToggleMembership: (userId: string, warehouseId: string) => void;
  getWarehouseStock: (warehouseId: string, itemId: string) => number;
  getItemNameById: (itemId: string) => string;
  getWarehouseNameById: (warehouseId: string) => string;
}

export function InventoryCountsTab({
  isRTL,
  canEdit,
  canManagePermissions,
  appData,
  warehouses,
  items,
  users,
  warehouseMemberships,
  stockCounts,
  cntWarehouseId,
  cntItemId,
  cntQty,
  cntReason,
  cntLines,
  cntNotes,
  recountingCount,
  recountQtys,
  recountNotes,
  onCntWarehouseIdChange,
  onCntItemIdChange,
  onCntQtyChange,
  onCntReasonChange,
  onCntNotesChange,
  onAddCountLine,
  onRemoveCountLine,
  onCreateStockCount,
  onStockCountAction,
  onOpenRecountModal,
  onCloseRecountModal,
  onRecountQtyChange,
  onRecountNotesChange,
  onToggleMembership,
  getWarehouseStock,
  getItemNameById,
  getWarehouseNameById,
}: InventoryCountsTabProps) {
  const { t } = useTranslation();

  const selectedBookQty = cntItemId ? getWarehouseStock(cntWarehouseId, cntItemId) : null;
  const parsedPendingQty = cntQty.trim() !== '' ? Number(cntQty) : Number.NaN;
  const hasValidPendingLine = Boolean(cntItemId) && Number.isFinite(parsedPendingQty) && parsedPendingQty >= 0;
  const pendingVariance = hasValidPendingLine && selectedBookQty !== null
    ? roundStock(parsedPendingQty - selectedBookQty)
    : null;
  const stagedVarianceCount = cntLines.filter(l => Math.abs(roundStock(l.countedQuantity - l.expectedQuantity)) > 1e-6).length;
  const stagedNetVariance = roundStock(cntLines.reduce((sum, l) => sum + (l.countedQuantity - l.expectedQuantity), 0));

  const handleEntryKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      onAddCountLine();
    }
  };

  return (
    <div className="space-y-4">
      {canEdit && (
        <div className="bg-card rounded-xl border border-border p-5 space-y-3 shadow-xs">
          <h3 className="font-headline text-sm font-bold text-foreground flex items-center gap-2">
            <ClipboardList size={16} className="text-primary" />
            <span>{isRTL ? 'جرد مخزني جديد' : 'New Stock Count'}</span>
          </h3>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-medium text-muted-foreground mb-1">{isRTL ? 'المخزن' : 'Warehouse'}</label>
              <select value={cntWarehouseId} onChange={e => onCntWarehouseIdChange(e.target.value)} className={inp}>
                {warehouses.filter(w => w.isActive).map(w => (
                  <option key={w.id} value={w.id}>{isRTL ? w.nameAr : w.name}</option>
                ))}
              </select>
            </div>
            <div>
              <label className="block text-xs font-medium text-muted-foreground mb-1">{isRTL ? 'ملاحظات' : 'Notes'}</label>
              <input
                value={cntNotes}
                onChange={e => onCntNotesChange(e.target.value)}
                placeholder={isRTL ? 'ملاحظات الجرد' : 'Stock count notes'}
                className={inp}
              />
            </div>
          </div>

          <div className="flex flex-wrap items-end gap-2">
            <div className="flex-1 min-w-[200px]">
              <label className="block text-xs font-medium text-muted-foreground mb-1">{isRTL ? 'الصنف' : 'Item'}</label>
              <select value={cntItemId} onChange={e => onCntItemIdChange(e.target.value)} className={inp}>
                <option value="">{isRTL ? '-- اختر صنف --' : '-- Select Item --'}</option>
                {items.map(i => (
                  <option key={i.id} value={i.id}>
                    {isRTL ? i.nameAr : i.name} ({isRTL ? 'الدفتري:' : 'Book:'} {getWarehouseStock(cntWarehouseId, i.id)})
                  </option>
                ))}
              </select>
            </div>
            <div className="w-32">
              <label className="block text-xs font-medium text-muted-foreground mb-1">{isRTL ? 'الكمية الفعلية' : 'Counted Qty'}</label>
              <input
                type="number"
                min={0}
                step="any"
                value={cntQty}
                onChange={e => onCntQtyChange(e.target.value)}
                onKeyDown={handleEntryKeyDown}
                placeholder={selectedBookQty !== null ? String(selectedBookQty) : '0'}
                className={`${inp} font-numeric`}
              />
            </div>
            <div className="w-40">
              <label className="block text-xs font-medium text-muted-foreground mb-1">{isRTL ? 'السبب' : 'Reason'}</label>
              <input
                value={cntReason}
                onChange={e => onCntReasonChange(e.target.value)}
                onKeyDown={handleEntryKeyDown}
                placeholder={isRTL ? 'اختياري' : 'Optional'}
                className={inp}
              />
            </div>
            <Button type="button" variant="outline" size="sm" onClick={onAddCountLine}>
              {isRTL ? '+ إضافة للجرد' : '+ Add Line'}
            </Button>
            <Button type="button" size="sm" onClick={onCreateStockCount}>
              {isRTL ? 'حفظ الجرد' : 'Save Count'}
              {(cntLines.length + (hasValidPendingLine && !cntLines.some(l => l.itemId === cntItemId) ? 1 : 0)) > 0
                ? ` (${cntLines.length + (hasValidPendingLine && !cntLines.some(l => l.itemId === cntItemId) ? 1 : 0)})`
                : ''}
            </Button>
          </div>

          {cntItemId && selectedBookQty !== null && (
            <div
              data-testid="stock-count-pending-preview"
              className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-primary/25 bg-primary/5 px-3 py-2 text-xs"
            >
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-semibold text-foreground">{getItemNameById(cntItemId)}</span>
                <span className="text-muted-foreground font-numeric">
                  {isRTL ? `الرصيد الدفتري: ${selectedBookQty}` : `Book Qty: ${selectedBookQty}`}
                </span>
                {pendingVariance !== null && (
                  <>
                    <span className="text-muted-foreground">→</span>
                    <span className="font-semibold text-foreground font-numeric">
                      {isRTL ? `الفعلي: ${roundStock(parsedPendingQty)}` : `Counted: ${roundStock(parsedPendingQty)}`}
                    </span>
                    <StatusBadge
                      tone={pendingVariance === 0 ? 'success' : pendingVariance > 0 ? 'pending' : 'error'}
                      label={
                        isRTL
                          ? `الفرق: ${pendingVariance > 0 ? `+${pendingVariance}` : pendingVariance}`
                          : `Variance: ${pendingVariance > 0 ? `+${pendingVariance}` : pendingVariance}`
                      }
                    />
                  </>
                )}
              </div>
              <span className="text-[11px] text-muted-foreground">
                {isRTL
                  ? 'اضغط «+ إضافة للجرد» لإضافة أصناف أخرى، أو «حفظ الجرد» للحفظ مباشرة.'
                  : 'Click "+ Add Line" to add more items, or "Save Count" to save directly.'}
              </span>
            </div>
          )}

          {cntLines.length > 0 && (
            <div
              data-testid="stock-count-staged-lines"
              className="rounded-xl border border-border bg-surface-container-low overflow-hidden"
            >
              <div className="px-3.5 py-2 border-b border-border flex flex-wrap items-center justify-between gap-2">
                <span className="text-xs font-semibold text-foreground">
                  {isRTL
                    ? `بنود الجرد الجاهزة للحفظ (${cntLines.length})`
                    : `Items Ready to Save (${cntLines.length})`}
                </span>
                <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
                  <StatusBadge
                    tone={stagedVarianceCount > 0 ? 'warning' : 'success'}
                    label={
                      isRTL
                        ? `أصناف بها فرق: ${stagedVarianceCount}`
                        : `With variance: ${stagedVarianceCount}`
                    }
                  />
                  <StatusBadge
                    tone={stagedNetVariance === 0 ? 'neutral' : stagedNetVariance > 0 ? 'success' : 'error'}
                    label={
                      isRTL
                        ? `صافي الفرق: ${stagedNetVariance > 0 ? `+${stagedNetVariance}` : stagedNetVariance}`
                        : `Net variance: ${stagedNetVariance > 0 ? `+${stagedNetVariance}` : stagedNetVariance}`
                    }
                  />
                </div>
              </div>
              <div className="overflow-x-auto">
                <table className="w-full text-xs">
                  <thead className="border-b border-border text-muted-foreground bg-card">
                    <tr>
                      <th className="py-2 px-3 text-start font-semibold">{isRTL ? 'الصنف' : 'Item'}</th>
                      <th className="py-2 px-3 text-end font-semibold">{isRTL ? 'الرصيد الدفتري' : 'Book Qty'}</th>
                      <th className="py-2 px-3 text-end font-semibold">{isRTL ? 'الكمية الفعلية' : 'Counted Qty'}</th>
                      <th className="py-2 px-3 text-center font-semibold">{isRTL ? 'الفرق' : 'Variance'}</th>
                      <th className="py-2 px-3 text-start font-semibold">{isRTL ? 'السبب' : 'Reason'}</th>
                      <th className="py-2 px-3 text-center font-semibold">{t('common.actions')}</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-border bg-card">
                    {cntLines.map(l => {
                      const variance = roundStock(l.countedQuantity - l.expectedQuantity);
                      return (
                        <tr key={l.itemId} className="hover:bg-surface-container-low transition-colors">
                          <td className="py-2 px-3 font-medium text-foreground">{getItemNameById(l.itemId)}</td>
                          <td className="py-2 px-3 text-end font-numeric text-muted-foreground">
                            <bdi dir="ltr" className="bidi-isolate">{l.expectedQuantity}</bdi>
                          </td>
                          <td className="py-2 px-3 text-end font-numeric font-semibold text-foreground">
                            <bdi dir="ltr" className="bidi-isolate">{l.countedQuantity}</bdi>
                          </td>
                          <td className="py-2 px-3 text-center">
                            <StatusBadge
                              tone={variance === 0 ? 'success' : variance > 0 ? 'pending' : 'error'}
                              label={variance > 0 ? `+${variance}` : String(variance)}
                            />
                          </td>
                          <td className="py-2 px-3 text-muted-foreground">{l.reason || '—'}</td>
                          <td className="py-2 px-3 text-center">
                            <button
                              aria-label={isRTL ? 'إزالة من الجرد' : 'Remove count line'}
                              type="button"
                              onClick={() => onRemoveCountLine(l.itemId)}
                              className="p-1 rounded-[6px] text-destructive hover:bg-destructive/10 transition-colors"
                            >
                              <X size={13} />
                            </button>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </div>
      )}

      {stockCounts.length === 0 ? (
        <StateFeedback
          state="empty"
          title={isRTL ? 'لا توجد عمليات جرد بعد' : 'No stock counts yet'}
          description={isRTL ? 'ابدأ عملية جرد فعلية لمطابقة أرصدة المخزن مع القيود.' : 'Create a physical stock count above to reconcile warehouse quantities.'}
        />
      ) : (
        <div className="bg-card rounded-xl border border-border overflow-hidden shadow-xs">
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="bg-surface-container-low text-xs text-muted-foreground border-b border-border">
                <tr>
                  <th className="py-3 px-4 text-start font-semibold">{isRTL ? 'رقم الجرد' : 'Count #'}</th>
                  <th className="py-3 px-4 text-start font-semibold">{isRTL ? 'المخزن' : 'Warehouse'}</th>
                  <th className="py-3 px-4 text-start font-semibold">{isRTL ? 'الفروقات' : 'Variances'}</th>
                  <th className="py-3 px-4 text-center font-semibold">{isRTL ? 'الحالة' : 'Status'}</th>
                  <th className="py-3 px-4 text-center font-semibold">{t('common.actions')}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {stockCounts.map(cnt => {
                  const drift = (cnt.status === 'draft' || cnt.status === 'approved') ? inspectStockCountDrift(appData, cnt.id) : null;
                  const hasDrift = Boolean(drift?.hasDrift);
                  const tone =
                    cnt.status === 'posted'
                      ? 'success'
                      : cnt.status === 'cancelled'
                        ? 'error'
                        : 'warning';
                  return (
                    <tr key={cnt.id} className="hover:bg-surface-container-low transition-colors">
                      <td className="py-3 px-4">
                        <CodeToken className="text-xs font-semibold text-primary">{cnt.countNumber}</CodeToken>
                        <div className="text-[11px] text-muted-foreground mt-0.5"><CodeToken>{cnt.date}</CodeToken></div>
                      </td>
                      <td className="py-3 px-4 text-xs text-foreground">{getWarehouseNameById(cnt.warehouseId)}</td>
                      <td className="py-3 px-4 text-xs text-foreground">
                        <div>
                          {cnt.lines.map(l => {
                            const variance = roundStock(l.countedQuantity - l.expectedQuantity);
                            return `${getItemNameById(l.itemId)} (${variance >= 0 ? `+${variance}` : variance})`;
                          }).join(', ')}
                        </div>
                        {hasDrift && drift && (
                          <div data-testid={`count-drift-warning-${cnt.id}`} className="mt-1 rounded-[8px] bg-amber-500/15 border border-amber-600/35 px-2.5 py-1 text-[11px] text-amber-900 dark:text-amber-200">
                            {isRTL ? 'تحرّك المخزون بعد بدء الجرد — يلزم إعادة الجرد قبل الترحيل:' : 'Stock moved after count capture — recount required before posting:'}{' '}
                            {drift.lines.filter(l => l.hasMoved).map(l => `${getItemNameById(l.itemId)} (${l.expectedQuantity} → ${l.currentQuantity})`).join(', ')}
                          </div>
                        )}
                      </td>
                      <td className="py-3 px-4 text-center">
                        <StatusBadge tone={tone} label={cnt.status} />
                      </td>
                      <td className="py-3 px-4">
                        <div className="flex flex-wrap items-center justify-center gap-1">
                          {canEdit && cnt.status === 'draft' && (
                            <button
                              data-testid={`approve-count-${cnt.id}`}
                              type="button"
                              onClick={() => onStockCountAction(cnt.id, 'approve')}
                              className="px-2.5 py-1 rounded-[8px] bg-primary/10 text-primary text-[11px] font-medium hover:bg-primary/20 transition-colors"
                            >
                              {isRTL ? 'اعتماد' : 'Approve'}
                            </button>
                          )}
                          {canEdit && cnt.status === 'approved' && (
                            <button
                              data-testid={`post-count-${cnt.id}`}
                              type="button"
                              disabled={hasDrift}
                              title={hasDrift ? (isRTL ? 'لا يمكن ترحيل جرد تحرك مخزونه — أعد الجرد أولاً' : 'Cannot post drifted count — recount first') : undefined}
                              onClick={() => onStockCountAction(cnt.id, 'post')}
                              className="px-2.5 py-1 rounded-[8px] bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 text-[11px] font-medium disabled:opacity-40 disabled:cursor-not-allowed hover:bg-emerald-500/25 transition-colors"
                            >
                              {isRTL ? 'ترحيل الجرد' : 'Post Adjustments'}
                            </button>
                          )}
                          {canEdit && (cnt.status === 'draft' || cnt.status === 'approved') && hasDrift && (
                            <button
                              data-testid={`recount-count-${cnt.id}`}
                              type="button"
                              onClick={() => onOpenRecountModal(cnt)}
                              className="px-2.5 py-1 rounded-[8px] bg-amber-500/15 text-amber-800 dark:text-amber-200 text-[11px] font-medium hover:bg-amber-500/25 transition-colors"
                            >
                              {isRTL ? 'إعادة الجرد' : 'Recount'}
                            </button>
                          )}
                          {canEdit && (cnt.status === 'draft' || cnt.status === 'approved') && (
                            <button
                              data-testid={`cancel-count-${cnt.id}`}
                              type="button"
                              onClick={() => onStockCountAction(cnt.id, 'cancel', { reason: isRTL ? 'ملغى بواسطة المستخدم' : 'Cancelled by user' })}
                              className="px-2.5 py-1 rounded-[8px] bg-destructive/10 text-destructive text-[11px] font-medium hover:bg-destructive/20 transition-colors"
                            >
                              {isRTL ? 'إلغاء' : 'Cancel'}
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {canManagePermissions && (
        <WarehousePermissionsCard
          isRTL={isRTL}
          users={users}
          warehouses={warehouses}
          warehouseMemberships={warehouseMemberships}
          onToggleMembership={onToggleMembership}
        />
      )}

      <ModalShell
        open={Boolean(recountingCount)}
        onClose={onCloseRecountModal}
        testId="recount-modal"
        title={recountingCount ? (isRTL ? `إعادة جرد ${recountingCount.countNumber}` : `Recount ${recountingCount.countNumber}`) : ''}
        subtitle={
          isRTL
            ? 'سيتم إلغاء الجرد القديم وإنشاء مسودة جرد جديدة مبنية على الأرصدة الحالية للمخزن.'
            : 'The stale count will be cancelled and replaced by a new draft captured against current warehouse balances.'
        }
        size="md"
        footer={
          recountingCount ? (
            <>
              <Button type="button" variant="outline" onClick={onCloseRecountModal}>
                {t('common.cancel')}
              </Button>
              <Button
                data-testid="confirm-recount-btn"
                type="button"
                onClick={() => {
                  const lines = recountingCount.lines.map(line => ({
                    itemId: line.itemId,
                    countedQuantity: roundStock(Number(recountQtys[line.itemId] ?? 0)),
                    reason: line.reason,
                  }));
                  if (lines.some(l => !Number.isFinite(l.countedQuantity) || l.countedQuantity < 0)) {
                    toast.error(isRTL ? 'أدخل كميات جرد صالحة غير سالبة' : 'Enter valid non-negative recount quantities');
                    return;
                  }
                  onStockCountAction(recountingCount.id, 'recount', { lines, notes: recountNotes.trim() || undefined });
                }}
              >
                {isRTL ? 'إنشاء إعادة الجرد' : 'Create Recount Draft'}
              </Button>
            </>
          ) : undefined
        }
      >
        {recountingCount && (
          <div className="space-y-3">
            <div className="space-y-2">
              {recountingCount.lines.map(line => {
                const currentBook = getWarehouseStock(recountingCount.warehouseId, line.itemId);
                return (
                  <div key={line.itemId} className="flex items-center justify-between gap-3 rounded-[10px] border border-border p-3 text-xs bg-surface-container-low">
                    <div className="min-w-0 flex-1">
                      <p className="font-medium text-foreground truncate">{getItemNameById(line.itemId)}</p>
                      <p className="text-muted-foreground font-numeric mt-0.5">
                        {isRTL ? `الرصيد الحالي بالمخزن: ${currentBook}` : `Current warehouse balance: ${currentBook}`}
                      </p>
                    </div>
                    <input
                      data-testid={`recount-qty-${line.itemId}`}
                      type="number"
                      min={0}
                      step="any"
                      value={recountQtys[line.itemId] ?? ''}
                      onChange={e => onRecountQtyChange(line.itemId, e.target.value)}
                      className="w-20 px-2 py-1.5 border border-border rounded-[8px] text-center font-numeric text-sm bg-card text-foreground"
                    />
                  </div>
                );
              })}
            </div>
            <div>
              <label className="block text-xs font-medium text-muted-foreground mb-1">
                {isRTL ? 'ملاحظات إعادة الجرد' : 'Recount Notes'}
              </label>
              <input
                value={recountNotes}
                onChange={e => onRecountNotesChange(e.target.value)}
                className={inp}
              />
            </div>
          </div>
        )}
      </ModalShell>
    </div>
  );
}
