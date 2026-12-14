import { useTranslation } from 'react-i18next';
import { ArrowLeftRight, Ban, Check, X } from 'lucide-react';
import { toast } from 'sonner';
import type { AppState, Item, User } from '@/types';
import {
  hasWarehouseAccess,
  roundStock,
  type StockTransfer,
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

interface InventoryTransfersTabProps {
  isRTL: boolean;
  canEdit: boolean;
  canManagePermissions: boolean;
  appData: AppState;
  user: User | null;
  activeBranchId?: string | null;
  warehouses: Warehouse[];
  items: Item[];
  users: User[];
  warehouseMemberships: WarehouseMembership[];
  stockTransfers: StockTransfer[];
  trFrom: string;
  trTo: string;
  trItemId: string;
  trQty: string;
  trLines: { itemId: string; quantity: number }[];
  trNotes: string;
  receivingTransfer: StockTransfer | null;
  receiveQtys: Record<string, string>;
  onTrFromChange: (v: string) => void;
  onTrToChange: (v: string) => void;
  onTrItemIdChange: (v: string) => void;
  onTrQtyChange: (v: string) => void;
  onAddTrLine: () => void;
  onRemoveTrLine: (itemId: string) => void;
  onTrNotesChange: (v: string) => void;
  onCreateTransfer: () => void;
  onTransferAction: (
    transferId: string,
    action: 'approve' | 'dispatch' | 'receive' | 'cancel',
    receivedLines?: Array<{ itemId: string; quantity: number }>,
  ) => void;
  onOpenReceiveModal: (tr: StockTransfer) => void;
  onCloseReceiveModal: () => void;
  onReceiveQtyChange: (itemId: string, value: string) => void;
  onToggleMembership: (userId: string, warehouseId: string) => void;
  getWarehouseStock: (warehouseId: string, itemId: string) => number;
  getItemNameById: (itemId: string) => string;
  getWarehouseNameById: (warehouseId: string) => string;
}

export function InventoryTransfersTab({
  isRTL,
  canEdit,
  canManagePermissions,
  appData,
  user,
  activeBranchId,
  warehouses,
  items,
  users,
  warehouseMemberships,
  stockTransfers,
  trFrom,
  trTo,
  trItemId,
  trQty,
  trLines,
  trNotes,
  receivingTransfer,
  receiveQtys,
  onTrFromChange,
  onTrToChange,
  onTrItemIdChange,
  onTrQtyChange,
  onAddTrLine,
  onRemoveTrLine,
  onTrNotesChange,
  onCreateTransfer,
  onTransferAction,
  onOpenReceiveModal,
  onCloseReceiveModal,
  onReceiveQtyChange,
  onToggleMembership,
  getWarehouseStock,
  getItemNameById,
  getWarehouseNameById,
}: InventoryTransfersTabProps) {
  const { t } = useTranslation();

  return (
    <div className="space-y-4">
      {canEdit && (
        <div className="bg-card rounded-xl border border-border p-5 space-y-3 shadow-xs">
          <h3 className="font-headline text-sm font-bold text-foreground flex items-center gap-2">
            <ArrowLeftRight size={16} className="text-primary" />
            <span>{isRTL ? 'إنشاء تحويل مخزني جديد' : 'Create Stock Transfer'}</span>
          </h3>
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <div>
              <label className="block text-xs font-medium text-muted-foreground mb-1">{isRTL ? 'من مخزن' : 'From Warehouse'}</label>
              <select value={trFrom} onChange={e => onTrFromChange(e.target.value)} className={inp}>
                {warehouses.filter(w => w.isActive).map(w => (
                  <option key={w.id} value={w.id}>{isRTL ? w.nameAr : w.name}</option>
                ))}
              </select>
            </div>
            <div>
              <label className="block text-xs font-medium text-muted-foreground mb-1">{isRTL ? 'إلى مخزن' : 'To Warehouse'}</label>
              <select value={trTo} onChange={e => onTrToChange(e.target.value)} className={inp}>
                <option value="">{isRTL ? '-- اختر الوجهة --' : '-- Select Destination --'}</option>
                {warehouses.filter(w => w.isActive && w.id !== trFrom).map(w => (
                  <option key={w.id} value={w.id}>{isRTL ? w.nameAr : w.name}</option>
                ))}
              </select>
            </div>
            <div>
              <label className="block text-xs font-medium text-muted-foreground mb-1">{isRTL ? 'ملاحظات' : 'Notes'}</label>
              <input
                value={trNotes}
                onChange={e => onTrNotesChange(e.target.value)}
                placeholder={isRTL ? 'ملاحظات التحويل' : 'Transfer notes'}
                className={inp}
              />
            </div>
          </div>

          <div className="flex flex-wrap items-end gap-2">
            <div className="flex-1 min-w-[200px]">
              <label className="block text-xs font-medium text-muted-foreground mb-1">{isRTL ? 'الصنف' : 'Item'}</label>
              <select value={trItemId} onChange={e => onTrItemIdChange(e.target.value)} className={inp}>
                <option value="">{isRTL ? '-- اختر صنف --' : '-- Select Item --'}</option>
                {items.map(i => (
                  <option key={i.id} value={i.id}>
                    {isRTL ? i.nameAr : i.name} ({isRTL ? 'المتاح:' : 'Avail:'} {getWarehouseStock(trFrom, i.id)})
                  </option>
                ))}
              </select>
            </div>
            <div className="w-28">
              <label className="block text-xs font-medium text-muted-foreground mb-1">{isRTL ? 'الكمية' : 'Qty'}</label>
              <input
                type="number"
                min={1}
                value={trQty}
                onChange={e => onTrQtyChange(e.target.value)}
                className={`${inp} font-numeric`}
              />
            </div>
            <Button type="button" variant="outline" size="sm" onClick={onAddTrLine}>
              {isRTL ? '+ إضافة سطر' : '+ Add Line'}
            </Button>
            <Button type="button" size="sm" onClick={onCreateTransfer}>
              {isRTL ? 'حفظ مسودة التحويل' : 'Create Transfer'}
            </Button>
          </div>

          {trLines.length > 0 && (
            <div className="flex flex-wrap gap-2 pt-1">
              {trLines.map(l => (
                <span key={l.itemId} className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-[8px] bg-surface-container-low border border-border text-xs">
                  <span>{getItemNameById(l.itemId)} × {l.quantity}</span>
                  <button
                    aria-label={isRTL ? 'إزالة من التحويل' : 'Remove transfer line'}
                    type="button"
                    onClick={() => onRemoveTrLine(l.itemId)}
                    className="text-destructive hover:opacity-80"
                  >
                    <X size={12} />
                  </button>
                </span>
              ))}
            </div>
          )}
        </div>
      )}

      {stockTransfers.length === 0 ? (
        <StateFeedback
          state="empty"
          title={isRTL ? 'لا توجد تحويلات مخزنية بعد' : 'No stock transfers yet'}
          description={isRTL ? 'أنشئ مسودة تحويل لنقل الكميات بين المخازن المصرح بها.' : 'Create a transfer draft above to move inventory between warehouses.'}
        />
      ) : (
        <div className="bg-card rounded-xl border border-border overflow-hidden shadow-xs">
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="bg-surface-container-low text-xs text-muted-foreground border-b border-border">
                <tr>
                  <th className="py-3 px-4 text-start font-semibold">{isRTL ? 'رقم التحويل' : 'Transfer #'}</th>
                  <th className="py-3 px-4 text-start font-semibold">{isRTL ? 'من ← إلى' : 'Route'}</th>
                  <th className="py-3 px-4 text-start font-semibold">{isRTL ? 'الأصناف' : 'Items'}</th>
                  <th className="py-3 px-4 text-center font-semibold">{isRTL ? 'الحالة' : 'Status'}</th>
                  <th className="py-3 px-4 text-center font-semibold">{t('common.actions')}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {stockTransfers.map(tr => {
                  const status = tr.status || 'draft';
                  const tone =
                    status === 'posted'
                      ? 'success'
                      : status === 'cancelled'
                        ? 'error'
                        : status === 'in_transit' || status === 'partially_received'
                          ? 'pending'
                          : 'warning';
                  return (
                    <tr key={tr.id} className="hover:bg-surface-container-low transition-colors">
                      <td className="py-3 px-4">
                        <CodeToken className="text-xs font-semibold text-primary">{tr.transferNumber}</CodeToken>
                        <div className="text-[11px] text-muted-foreground mt-0.5"><CodeToken>{tr.date}</CodeToken></div>
                      </td>
                      <td className="py-3 px-4 text-xs text-foreground">
                        {getWarehouseNameById(tr.fromWarehouseId)} → {getWarehouseNameById(tr.toWarehouseId)}
                      </td>
                      <td className="py-3 px-4 text-xs text-foreground">
                        {tr.items.map(i => {
                          const rec = i.receivedQuantity ?? 0;
                          const showRec = ['in_transit', 'partially_received', 'posted'].includes(status);
                          return `${getItemNameById(i.itemId)} (${showRec ? `${rec}/${i.quantity}` : i.quantity})`;
                        }).join(', ')}
                      </td>
                      <td className="py-3 px-4 text-center">
                        <StatusBadge tone={tone} label={status} />
                      </td>
                      <td className="py-3 px-4">
                        <div className="flex items-center justify-center gap-1 flex-wrap">
                          {canEdit && status === 'draft' && (
                            <button
                              data-testid={`approve-transfer-${tr.id}`}
                              type="button"
                              onClick={() => onTransferAction(tr.id, 'approve')}
                              className="px-2.5 py-1 rounded-[8px] bg-primary/10 text-primary text-[11px] font-medium hover:bg-primary/20 transition-colors"
                            >
                              {isRTL ? 'اعتماد' : 'Approve'}
                            </button>
                          )}
                          {canEdit && status === 'approved' && hasWarehouseAccess(appData, tr.fromWarehouseId ?? undefined, user, (tr.branchId ?? activeBranchId) || undefined) && (
                            <button
                              data-testid={`dispatch-transfer-${tr.id}`}
                              type="button"
                              onClick={() => onTransferAction(tr.id, 'dispatch')}
                              className="px-2.5 py-1 rounded-[8px] bg-primary text-primary-foreground text-[11px] font-medium hover:opacity-90 transition-opacity"
                            >
                              {isRTL ? 'صرف' : 'Dispatch'}
                            </button>
                          )}
                          {canEdit && (status === 'in_transit' || status === 'partially_received') && hasWarehouseAccess(appData, tr.toWarehouseId ?? undefined, user, (tr.branchId ?? activeBranchId) || undefined) && (
                            <button
                              data-testid={`receive-transfer-${tr.id}`}
                              type="button"
                              onClick={() => onOpenReceiveModal(tr)}
                              className="px-2.5 py-1 rounded-[8px] bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 text-[11px] font-medium inline-flex items-center gap-1 hover:bg-emerald-500/25 transition-colors"
                            >
                              <Check size={12} />
                              {status === 'partially_received' ? (isRTL ? 'استلام المتبقي' : 'Receive Rest') : (isRTL ? 'استلام' : 'Receive')}
                            </button>
                          )}
                          {canEdit && (status === 'draft' || status === 'approved') && (
                            <button
                              data-testid={`cancel-transfer-${tr.id}`}
                              type="button"
                              onClick={() => onTransferAction(tr.id, 'cancel')}
                              className="px-2.5 py-1 rounded-[8px] bg-destructive/10 text-destructive text-[11px] font-medium inline-flex items-center gap-1 hover:bg-destructive/20 transition-colors"
                            >
                              <Ban size={12} />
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
        open={Boolean(receivingTransfer)}
        onClose={onCloseReceiveModal}
        testId="receive-transfer-modal"
        title={receivingTransfer ? (isRTL ? `استلام التحويل ${receivingTransfer.transferNumber}` : `Receive Transfer ${receivingTransfer.transferNumber}`) : ''}
        subtitle={receivingTransfer ? `${getWarehouseNameById(receivingTransfer.fromWarehouseId)} → ${getWarehouseNameById(receivingTransfer.toWarehouseId)}` : ''}
        size="md"
        footer={
          receivingTransfer ? (
            <>
              <Button type="button" variant="outline" onClick={onCloseReceiveModal}>
                {t('common.cancel')}
              </Button>
              <Button
                data-testid="confirm-receive-transfer"
                type="button"
                onClick={() => {
                  const receivedLines = receivingTransfer.items
                    .map(line => ({ itemId: line.itemId, quantity: roundStock(Number(receiveQtys[line.itemId] || 0)) }))
                    .filter(line => line.quantity > 0);
                  if (receivedLines.length === 0) {
                    toast.error(isRTL ? 'أدخل كمية مستلمة أكبر من صفر' : 'Enter a received quantity greater than zero');
                    return;
                  }
                  onTransferAction(receivingTransfer.id, 'receive', receivedLines);
                }}
              >
                {isRTL ? 'تأكيد الاستلام' : 'Confirm Receipt'}
              </Button>
            </>
          ) : undefined
        }
      >
        {receivingTransfer && (
          <div className="space-y-2">
            {receivingTransfer.items.map(line => {
              const already = line.receivedQuantity ?? 0;
              const remaining = roundStock(Math.max(0, line.quantity - already));
              if (remaining <= 0) return null;
              return (
                <div key={line.itemId} className="flex items-center justify-between gap-3 rounded-[10px] border border-border p-3 text-xs bg-surface-container-low">
                  <div className="min-w-0 flex-1">
                    <p className="font-medium text-foreground truncate">{getItemNameById(line.itemId)}</p>
                    <p className="text-muted-foreground font-numeric mt-0.5">
                      {isRTL ? `مُرسل: ${line.quantity} | مُستلم: ${already} | متبقي: ${remaining}` : `Sent: ${line.quantity} | Recv: ${already} | Left: ${remaining}`}
                    </p>
                  </div>
                  <input
                    data-testid={`receive-qty-${line.itemId}`}
                    type="number"
                    min={0}
                    max={remaining}
                    step="any"
                    value={receiveQtys[line.itemId] ?? ''}
                    onChange={e => onReceiveQtyChange(line.itemId, e.target.value)}
                    className="w-20 px-2 py-1.5 border border-border rounded-[8px] text-center font-numeric text-sm bg-card text-foreground"
                  />
                </div>
              );
            })}
          </div>
        )}
      </ModalShell>
    </div>
  );
}
