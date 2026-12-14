import { useTranslation } from 'react-i18next';
import {
  Search,
  Package,
  AlertTriangle,
  Warehouse as WarehouseIcon,
  ChevronRight,
  ChevronLeft,
  X,
} from 'lucide-react';
import type { Item } from '@/types';
import type { Warehouse } from '@/services/warehouse';
import { CodeToken } from '@/components/ui/CodeToken';
import { StateFeedback } from '@/components/ui/StateFeedback';
import { POSShortcutGuide } from './POSShortcutGuide';

interface PosProductCatalogProps {
  isRTL: boolean;
  searchQuery: string;
  onSearchChange: (value: string) => void;
  onBarcodeEnter: (code: string) => void;
  authorizedWarehouses: Warehouse[];
  selectedWarehouseId: string;
  selectedWarehouseLabel: string;
  onSelectWarehouse: (warehouseId: string) => void;
  paginatedProducts: Item[];
  totalFilteredCount: number;
  currentPage: number;
  productPages: number;
  onPageChange: (nextPage: number) => void;
  itemWarehouseQty: (item: Item) => number;
  onAddToCart: (item: Item) => void;
  formatCurrency: (val: number) => string;
}

/** POS catalog column: barcode search first, warehouse selector, and interactive product cards. */
export function PosProductCatalog({
  isRTL,
  searchQuery,
  onSearchChange,
  onBarcodeEnter,
  authorizedWarehouses,
  selectedWarehouseId,
  selectedWarehouseLabel,
  onSelectWarehouse,
  paginatedProducts,
  totalFilteredCount,
  currentPage,
  productPages,
  onPageChange,
  itemWarehouseQty,
  onAddToCart,
  formatCurrency,
}: PosProductCatalogProps) {
  const { t } = useTranslation();

  return (
    <div className="lg:col-span-6 xl:col-span-7 space-y-4">
      <div className="bg-card rounded-xl border border-border p-4 shadow-xs space-y-3">
        <div className="relative">
          <Search
            className="absolute top-1/2 -translate-y-1/2 start-3 w-4 h-4 text-muted-foreground pointer-events-none"
            aria-hidden="true"
          />
          <input
            id="pos-search-input"
            type="text"
            value={searchQuery}
            onChange={e => onSearchChange(e.target.value)}
            onKeyDown={e => {
              if (e.key === 'Enter') {
                const code = searchQuery.trim().toLowerCase();
                if (!code) return;
                e.preventDefault();
                onBarcodeEnter(code);
              }
            }}
            placeholder={`${t('sales.productSearch')} (F2)`}
            className="w-full ps-9 pe-9 py-2.5 border border-border rounded-[10px] text-sm focus:outline-none focus:ring-2 focus:ring-primary bg-surface-container-low focus:bg-card text-foreground"
          />
          {searchQuery && (
            <button
              type="button"
              aria-label={isRTL ? 'مسح البحث' : 'Clear search'}
              onClick={() => onSearchChange('')}
              className="absolute top-1/2 -translate-y-1/2 end-2.5 p-1 rounded-md text-muted-foreground hover:text-foreground hover:bg-surface-container-low"
            >
              <X size={14} />
            </button>
          )}
        </div>

        <POSShortcutGuide isRTL={isRTL} />
      </div>

      {authorizedWarehouses.length === 0 ? (
        <div
          data-testid="pos-no-warehouse-banner"
          role="alert"
          className="rounded-xl border border-destructive/40 bg-destructive/10 p-3.5 text-sm text-destructive flex items-center gap-2.5"
        >
          <AlertTriangle size={16} className="shrink-0" />
          <span>
            {isRTL
              ? 'لا يوجد مخزن مصرح لك بالبيع منه حالياً. تواصل مع المدير لتعيين صلاحية مخزن.'
              : 'No authorized warehouse is assigned to your account. Contact an administrator to assign a warehouse.'}
          </span>
        </div>
      ) : (
        <div className="bg-card rounded-xl border border-border px-4 py-2.5 shadow-xs flex items-center justify-between gap-3 flex-wrap">
          <div className="flex items-center gap-2 text-xs font-medium text-muted-foreground">
            <span className="inline-flex items-center justify-center w-7 h-7 rounded-lg bg-surface-container-low text-primary">
              <WarehouseIcon size={15} />
            </span>
            <span>{isRTL ? 'مخزن الصرف' : 'Fulfillment Warehouse'}</span>
          </div>
          {authorizedWarehouses.length === 1 ? (
            <span
              data-testid="pos-warehouse-badge"
              className="px-3 py-1 rounded-full bg-primary/10 text-primary text-xs font-semibold"
            >
              {selectedWarehouseLabel}
            </span>
          ) : (
            <select
              id="pos-warehouse-select"
              data-testid="pos-warehouse-select"
              value={selectedWarehouseId}
              onChange={e => onSelectWarehouse(e.target.value)}
              className="px-3 py-1.5 border border-border rounded-[10px] text-xs font-medium bg-surface-container-low text-foreground focus:outline-none focus:ring-2 focus:ring-primary"
            >
              {authorizedWarehouses.map(wh => (
                <option key={wh.id} value={wh.id}>
                  {isRTL ? (wh.nameAr || wh.name) : (wh.name || wh.nameAr)}
                </option>
              ))}
            </select>
          )}
        </div>
      )}

      {totalFilteredCount === 0 ? (
        <StateFeedback
          state={searchQuery.trim() ? 'no-results' : 'empty'}
          title={
            searchQuery.trim()
              ? (isRTL ? 'لا توجد أصناف مطابقة للبحث' : 'No matching products')
              : (isRTL ? 'لا توجد أصناف متاحة في هذا المخزن' : 'No sellable items in this warehouse')
          }
          description={
            searchQuery.trim()
              ? (isRTL ? 'جرّب اسمًا آخر أو امسح الباركود أو أزل نص البحث.' : 'Try another name, barcode, or clear the search query.')
              : undefined
          }
          actionLabel={searchQuery.trim() ? (isRTL ? 'مسح البحث' : 'Clear search') : undefined}
          onAction={searchQuery.trim() ? () => onSearchChange('') : undefined}
        />
      ) : (
        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-2 xl:grid-cols-3 2xl:grid-cols-4 gap-3">
          {paginatedProducts.map(item => {
            const whQty = itemWarehouseQty(item);
            const lowOrZero = whQty <= item.minStockLevel || whQty <= 0;
            return (
              <button
                key={item.id}
                type="button"
                data-testid={`pos-product-${item.id}`}
                onClick={() => onAddToCart(item)}
                className="group bg-card rounded-xl border border-border p-3 shadow-xs hover:shadow-sm hover:border-primary/60 hover:bg-surface-container-low transition-all active:scale-[0.98] text-start flex flex-col justify-between gap-2"
              >
                <div>
                  <div className="w-full h-20 bg-surface-container-low rounded-[10px] mb-2.5 flex items-center justify-center overflow-hidden border border-border/50">
                    {item.image ? (
                      <img
                        src={item.image}
                        alt={isRTL ? item.nameAr || item.name : item.name}
                        className="w-full h-full object-cover"
                      />
                    ) : (
                      <Package size={26} className="text-muted-foreground/50 group-hover:text-primary/70 transition-colors" />
                    )}
                  </div>
                  <p className="text-xs font-semibold text-foreground truncate">
                    {isRTL ? item.nameAr : item.name}
                  </p>
                  {item.barcode && (
                    <CodeToken className="text-[11px] text-muted-foreground mt-0.5 truncate max-w-full">
                      {item.barcode}
                    </CodeToken>
                  )}
                </div>
                <div className="flex flex-wrap items-center justify-between gap-1.5 pt-1.5 border-t border-border/60 w-full">
                  <bdi dir="ltr" className="text-[13px] font-bold text-primary font-mono tabular-nums whitespace-nowrap">
                    {formatCurrency(item.salePrice)}
                  </bdi>
                  <span
                    className={`text-[11px] px-2 py-0.5 rounded-full font-medium tabular-nums whitespace-nowrap shrink-0 ${
                      whQty <= 0
                        ? 'bg-amber-500/15 text-amber-700 dark:text-amber-300'
                        : lowOrZero
                          ? 'bg-amber-500/10 text-amber-700 dark:text-amber-300'
                          : 'bg-emerald-500/12 text-emerald-800 dark:text-emerald-200'
                    }`}
                  >
                    {t('common.stock')}: {whQty}
                  </span>
                </div>
              </button>
            );
          })}
        </div>
      )}

      {productPages > 1 && (
        <div className="flex items-center justify-center gap-2 pt-1">
          <button
            type="button"
            aria-label={isRTL ? 'الصفحة السابقة' : 'Previous page'}
            onClick={() => onPageChange(Math.max(1, currentPage - 1))}
            disabled={currentPage === 1}
            className="p-1.5 rounded-lg border border-border bg-card hover:bg-surface-container-low disabled:opacity-30"
          >
            {isRTL ? <ChevronRight size={16} /> : <ChevronLeft size={16} />}
          </button>
          <span className="text-xs font-medium text-muted-foreground tabular-nums px-2">
            {currentPage} / {productPages}
          </span>
          <button
            type="button"
            aria-label={isRTL ? 'الصفحة التالية' : 'Next page'}
            onClick={() => onPageChange(Math.min(productPages, currentPage + 1))}
            disabled={currentPage === productPages}
            className="p-1.5 rounded-lg border border-border bg-card hover:bg-surface-container-low disabled:opacity-30"
          >
            {isRTL ? <ChevronLeft size={16} /> : <ChevronRight size={16} />}
          </button>
        </div>
      )}
    </div>
  );
}
