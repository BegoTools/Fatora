import { useTranslation } from 'react-i18next';
import { Edit2, Trash2, Warehouse as WarehouseIcon } from 'lucide-react';
import type { Branch, Item, User } from '@/types';
import type { Warehouse, WarehouseMembership } from '@/services/warehouse';
import { Button } from '@/components/ui/button';
import { CodeToken } from '@/components/ui/CodeToken';
import { StatusBadge } from '@/components/ui/StatusBadge';
import { StateFeedback } from '@/components/ui/StateFeedback';
import { WarehousePermissionsCard } from '@/components/inventory/WarehousePermissionsCard';

const inp =
  'w-full px-3 py-2 border border-border rounded-[10px] text-sm focus:outline-none focus:ring-2 focus:ring-primary bg-card text-foreground';

interface InventoryWarehousesTabProps {
  isRTL: boolean;
  canEdit: boolean;
  canManagePermissions: boolean;
  warehouses: Warehouse[];
  branches: Branch[];
  items: Item[];
  users: User[];
  warehouseMemberships: WarehouseMembership[];
  whName: string;
  whNameAr: string;
  whCode: string;
  whAddress: string;
  whBranchId: string;
  editingWarehouseId: string | null;
  onWhNameChange: (v: string) => void;
  onWhNameArChange: (v: string) => void;
  onWhCodeChange: (v: string) => void;
  onWhAddressChange: (v: string) => void;
  onWhBranchIdChange: (v: string) => void;
  onSaveWarehouse: () => void;
  onCancelEdit: () => void;
  onStartEdit: (wh: Warehouse) => void;
  onDeleteWarehouse: (id: string) => void;
  onToggleMembership: (userId: string, warehouseId: string) => void;
  getItemWarehouseQty: (item: Item, warehouseId: string) => number;
}

export function InventoryWarehousesTab({
  isRTL,
  canEdit,
  canManagePermissions,
  warehouses,
  branches,
  items,
  users,
  warehouseMemberships,
  whName,
  whNameAr,
  whCode,
  whAddress,
  whBranchId,
  editingWarehouseId,
  onWhNameChange,
  onWhNameArChange,
  onWhCodeChange,
  onWhAddressChange,
  onWhBranchIdChange,
  onSaveWarehouse,
  onCancelEdit,
  onStartEdit,
  onDeleteWarehouse,
  onToggleMembership,
  getItemWarehouseQty,
}: InventoryWarehousesTabProps) {
  const { t } = useTranslation();

  return (
    <div className="space-y-4">
      {canEdit && (
        <div className="bg-card rounded-xl border border-border p-5 space-y-3 shadow-xs">
          <h3 className="font-headline text-sm font-bold text-foreground flex items-center gap-2">
            <WarehouseIcon size={16} className="text-primary" />
            <span>
              {editingWarehouseId
                ? (isRTL ? 'تعديل مخزن' : 'Edit Warehouse')
                : (isRTL ? 'إضافة مخزن جديد' : 'Add Warehouse')}
            </span>
          </h3>
          <div className="grid grid-cols-1 sm:grid-cols-4 gap-3">
            <input
              value={whNameAr}
              onChange={e => onWhNameArChange(e.target.value)}
              placeholder={isRTL ? 'الاسم بالعربية' : 'Arabic Name'}
              className={inp}
            />
            <input
              value={whName}
              onChange={e => onWhNameChange(e.target.value)}
              placeholder={isRTL ? 'الاسم بالإنجليزية' : 'English Name'}
              className={inp}
            />
            <input
              value={whCode}
              onChange={e => onWhCodeChange(e.target.value)}
              placeholder={isRTL ? 'الكود (مثال WH-2)' : 'Code (e.g. WH-2)'}
              className={`${inp} font-mono`}
            />
            <input
              value={whAddress}
              onChange={e => onWhAddressChange(e.target.value)}
              placeholder={isRTL ? 'العنوان (اختياري)' : 'Address (optional)'}
              className={inp}
            />
          </div>
          {branches.length > 0 && (
            <div className="max-w-xs">
              <label className="block text-xs font-medium text-muted-foreground mb-1">
                {isRTL ? 'الفرع المرتبط (اختياري)' : 'Linked Branch (optional)'}
              </label>
              <select
                value={whBranchId}
                onChange={e => onWhBranchIdChange(e.target.value)}
                className={inp}
              >
                <option value="">{isRTL ? 'عام لكل الفروع' : 'All Branches'}</option>
                {branches.filter(b => b.isActive).map(b => (
                  <option key={b.id} value={b.id}>{isRTL ? b.nameAr : b.name}</option>
                ))}
              </select>
            </div>
          )}
          <div className="flex items-center gap-2">
            <Button type="button" size="sm" onClick={onSaveWarehouse}>
              {editingWarehouseId
                ? (isRTL ? 'حفظ التعديل' : 'Save Changes')
                : (isRTL ? 'إضافة مخزن' : 'Add Warehouse')}
            </Button>
            {editingWarehouseId && (
              <Button type="button" size="sm" variant="outline" onClick={onCancelEdit}>
                {t('common.cancel')}
              </Button>
            )}
          </div>
        </div>
      )}

      {warehouses.length === 0 ? (
        <StateFeedback
          state="empty"
          title={isRTL ? 'لا توجد مخازن معرفة' : 'No warehouses defined'}
        />
      ) : (
        <div className="bg-card rounded-xl border border-border overflow-hidden shadow-xs">
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="bg-surface-container-low text-xs text-muted-foreground border-b border-border">
                <tr>
                  <th className="py-3 px-4 text-start font-semibold">{isRTL ? 'الكود' : 'Code'}</th>
                  <th className="py-3 px-4 text-start font-semibold">{isRTL ? 'اسم المخزن' : 'Warehouse'}</th>
                  <th className="py-3 px-4 text-center font-semibold">{isRTL ? 'إجمالي الوحدات' : 'Total Units'}</th>
                  <th className="py-3 px-4 text-center font-semibold">{isRTL ? 'الحالة' : 'Status'}</th>
                  <th className="py-3 px-4 text-center font-semibold">{t('common.actions')}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {warehouses.map(wh => {
                  const totalUnits = items.reduce((sum, item) => sum + getItemWarehouseQty(item, wh.id), 0);
                  return (
                    <tr key={wh.id} className="hover:bg-surface-container-low transition-colors">
                      <td className="py-3 px-4">
                        <CodeToken className="text-xs font-semibold text-primary">{wh.code}</CodeToken>
                      </td>
                      <td className="py-3 px-4 font-medium text-foreground">
                        <div>{isRTL ? wh.nameAr : wh.name}</div>
                        {wh.address && <div className="text-[11px] text-muted-foreground">{wh.address}</div>}
                      </td>
                      <td className="py-3 px-4 text-center font-numeric font-medium">
                        <bdi dir="ltr" className="bidi-isolate">{totalUnits}</bdi>
                      </td>
                      <td className="py-3 px-4 text-center">
                        <StatusBadge
                          tone={wh.isActive ? 'success' : 'neutral'}
                          label={
                            wh.isMain
                              ? (isRTL ? 'رئيسي' : 'Main')
                              : (wh.isActive ? (isRTL ? 'نشط' : 'Active') : (isRTL ? 'معطل' : 'Inactive'))
                          }
                        />
                      </td>
                      <td className="py-3 px-4">
                        <div className="flex items-center justify-center gap-1">
                          {canEdit && (
                            <>
                              <button
                                aria-label={isRTL ? 'تعديل المخزن' : 'Edit warehouse'}
                                type="button"
                                onClick={() => onStartEdit(wh)}
                                className="p-1.5 rounded-[8px] hover:bg-primary/10 text-primary transition-colors"
                              >
                                <Edit2 size={14} />
                              </button>
                              {!wh.isMain && (
                                <button
                                  aria-label={isRTL ? 'حذف المخزن' : 'Delete warehouse'}
                                  type="button"
                                  onClick={() => onDeleteWarehouse(wh.id)}
                                  className="p-1.5 rounded-[8px] hover:bg-destructive/10 text-destructive transition-colors"
                                >
                                  <Trash2 size={14} />
                                </button>
                              )}
                            </>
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
    </div>
  );
}
