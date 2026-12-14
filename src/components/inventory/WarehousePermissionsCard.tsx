import { useTranslation } from 'react-i18next';
import type { User } from '@/types';
import type { Warehouse, WarehouseMembership } from '@/services/warehouse';

interface WarehousePermissionsCardProps {
  isRTL: boolean;
  users: User[];
  warehouses: Warehouse[];
  warehouseMemberships: WarehouseMembership[];
  onToggleMembership: (userId: string, warehouseId: string) => void;
}

export function WarehousePermissionsCard({
  isRTL,
  users,
  warehouses,
  warehouseMemberships,
  onToggleMembership,
}: WarehousePermissionsCardProps) {
  const { t } = useTranslation();
  const activeUsers = users.filter(u => u.isActive && u.role !== 'owner');
  const activeWarehouses = warehouses.filter(w => w.isActive);

  if (activeUsers.length === 0 || activeWarehouses.length === 0) return null;

  return (
    <div className="bg-card rounded-xl border border-border p-5 space-y-3 shadow-xs">
      <div>
        <h3 className="font-headline text-sm font-bold text-foreground">
          {isRTL ? 'صلاحيات المخازن للمستخدمين' : 'User Warehouse Permissions'}
        </h3>
        <p className="text-xs text-muted-foreground mt-0.5">
          {isRTL
            ? 'إذا لم تُحدد صلاحيات لأي مستخدم تظل جميع المخازن متاحة. فور تحديد مخازن، يلتزم غير المالك بالمخازن المخصصة له فقط.'
            : 'When no memberships are assigned, all active warehouses are accessible. Once assigned, non-owners are restricted to their assigned warehouses.'}
        </p>
      </div>
      <div className="overflow-x-auto border border-border rounded-xl">
        <table className="w-full text-xs">
          <thead className="bg-surface-container-low text-muted-foreground border-b border-border">
            <tr>
              <th className="py-2.5 px-3 text-start font-semibold">
                {isRTL ? 'المستخدم' : t('common.name')}
              </th>
              {activeWarehouses.map(wh => (
                <th key={wh.id} className="py-2.5 px-3 text-center font-semibold">
                  {isRTL ? wh.nameAr : wh.name}
                </th>
              ))}
            </tr>
          </thead>
          <tbody className="divide-y divide-border">
            {activeUsers.map(u => (
              <tr key={u.id} className="hover:bg-surface-container-low transition-colors">
                <td className="py-2.5 px-3 font-medium text-foreground">
                  {u.name} <span className="text-muted-foreground">({u.role})</span>
                </td>
                {activeWarehouses.map(wh => {
                  const assigned = warehouseMemberships.some(
                    m => m.userId === u.id && m.warehouseId === wh.id && m.isActive,
                  );
                  return (
                    <td key={wh.id} className="py-2.5 px-3 text-center">
                      <input
                        type="checkbox"
                        checked={assigned}
                        onChange={() => onToggleMembership(u.id, wh.id)}
                        aria-label={`${u.name} - ${wh.name}`}
                        className="w-4 h-4 accent-primary cursor-pointer"
                      />
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
