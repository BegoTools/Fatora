import { AlertTriangle, X } from 'lucide-react';
import { FocusTrap } from '@/components/ui/FocusTrap';
import { SyncReview, RecoveryDownload } from '@/components/SyncReview';
import type { SyncConflictSummary } from '@/services/saleReplay';
import type { Warehouse } from '@/services/warehouse';

interface SyncConflictModalProps {
  open: boolean;
  isRTL: boolean;
  administrator: boolean;
  resolving: boolean;
  busy: boolean;
  conflictSummary: SyncConflictSummary | null;
  warehouses?: Warehouse[];
  onClose: () => void;
  onResolve: (strategy: 'accept_cloud' | 'keep_local' | 'merge_local_sales', note: string) => void;
  onRecheck: () => void;
}

export function SyncConflictModal({
  open,
  isRTL,
  administrator,
  resolving,
  busy,
  conflictSummary,
  warehouses,
  onClose,
  onResolve,
  onRecheck,
}: SyncConflictModalProps) {
  if (!open) return null;

  return (
    <FocusTrap>
      <div
        role="dialog"
        aria-modal="true"
        aria-label={isRTL ? 'حل تعارض المزامنة' : 'Resolve Sync Conflict'}
        className="fixed inset-0 z-[70] flex items-center justify-center bg-black/50 p-4 backdrop-blur-sm"
        onKeyDown={e => {
          if (e.key === 'Escape' && !resolving) onClose();
        }}
      >
        <div className="bg-card rounded-xl shadow-xl border border-border w-full max-w-xl max-h-[90vh] overflow-y-auto">
          <div className="p-5 border-b border-border flex items-center justify-between gap-3">
            <div className="flex items-center gap-2 text-amber-600 dark:text-amber-400">
              <AlertTriangle size={20} />
              <h3 className="font-headline text-base font-bold text-foreground">
                {isRTL ? 'تعارض في المزامنة السحابية' : 'Cloud Sync Conflict'}
              </h3>
            </div>
            <button
              aria-label={isRTL ? 'إغلاق' : 'Close'}
              type="button"
              disabled={resolving}
              onClick={onClose}
              className="p-1.5 rounded-[8px] hover:bg-surface-container-low text-muted-foreground disabled:opacity-50"
            >
              <X size={18} />
            </button>
          </div>
          <div className="space-y-3 p-5 text-sm">
            {!administrator ? (
              <p>
                {isRTL
                  ? 'البيانات المحلية محفوظة. اطلب من المالك أو المسؤول مراجعة التعارض من هذا الجهاز.'
                  : 'Local data is preserved. Ask an owner or administrator to review on this device.'}
              </p>
            ) : (
              <>
                {conflictSummary ? (
                  <SyncReview
                    ar={isRTL}
                    summary={conflictSummary}
                    warehouses={warehouses}
                    busy={resolving || busy}
                    resolve={onResolve}
                  />
                ) : (
                  <p>{isRTL ? 'نحتاج اتصالًا بالسحابة لعرض المقارنة.' : 'A cloud connection is required for comparison.'}</p>
                )}
                <div className="flex flex-wrap items-center justify-between gap-2 pt-2">
                  <button
                    type="button"
                    disabled={resolving}
                    className="h-9 rounded-[10px] border border-border px-3 text-xs font-medium hover:bg-surface-container-low"
                    onClick={onRecheck}
                  >
                    {isRTL ? 'إعادة الفحص' : 'Recheck'}
                  </button>
                  <RecoveryDownload ar={isRTL} />
                </div>
              </>
            )}
          </div>
        </div>
      </div>
    </FocusTrap>
  );
}
