import type { AppState, SaleInvoice, ExchangeInvoice, ReturnInvoice } from '@/types';
import { generateSequentialNumber } from './idAndNumbering';

export interface SaleReplayHandler {
  (cloudState: AppState, unsyncedSales: SaleInvoice[], unsyncedReturns: ReturnInvoice[], unsyncedExchanges: ExchangeInvoice[]): AppState;
}

let registeredReplayHandler: SaleReplayHandler | null = null;

/**
 * Registers the reducer-backed replay function from AppContext without
 * creating a circular import between fileStore and AppContext.
 */
export function registerConflictReplayHandler(handler: SaleReplayHandler): void {
  registeredReplayHandler = handler;
}

export function getRegisteredConflictReplayHandler(): SaleReplayHandler | null {
  return registeredReplayHandler;
}

export interface SyncConflictSummary {
  unsyncedSalesCount: number;
  unsyncedSalesTotal: number;
  unsyncedSalesNumbers: string[];
  unsyncedReturnsCount: number;
  unsyncedExchangesCount: number;
}

export function summarizeSyncDivergence(localState: AppState, cloudState: AppState): SyncConflictSummary {
  const cloudSaleIds = new Set((cloudState.salesInvoices || []).map(s => s.id));
  const cloudReturnIds = new Set((cloudState.returns || []).map(r => r.id));
  const cloudExchangeIds = new Set((cloudState.exchanges || []).map(e => e.id));

  const unsyncedSales = (localState.salesInvoices || []).filter(s => !cloudSaleIds.has(s.id));
  const unsyncedReturns = (localState.returns || []).filter(r => !cloudReturnIds.has(r.id));
  const unsyncedExchanges = (localState.exchanges || []).filter(e => !cloudExchangeIds.has(e.id));

  const unsyncedSalesTotal = Math.round(
    unsyncedSales.reduce((sum, s) => sum + (Number(s.total) || 0), 0) * 100,
  ) / 100;

  return {
    unsyncedSalesCount: unsyncedSales.length,
    unsyncedSalesTotal,
    unsyncedSalesNumbers: unsyncedSales.map(s => s.invoiceNumber),
    unsyncedReturnsCount: unsyncedReturns.length,
    unsyncedExchangesCount: unsyncedExchanges.length,
  };
}

export function computeNextInvoiceNumbers(
  cloudState: AppState,
  unsyncedSales: SaleInvoice[],
): { renumberedSales: SaleInvoice[]; renamedNumbers: Array<{ from: string; to: string }> } {
  const existingNumbers = new Set((cloudState.salesInvoices || []).map(s => s.invoiceNumber));
  const runningNumbers = (cloudState.salesInvoices || []).map(s => s.invoiceNumber);
  const renamedNumbers: Array<{ from: string; to: string }> = [];

  const sorted = [...unsyncedSales].sort((a, b) => (a.createdAt || '').localeCompare(b.createdAt || ''));
  const renumberedSales = sorted.map(sale => {
    let nextNumber = sale.invoiceNumber;
    if (existingNumbers.has(nextNumber)) {
      nextNumber = generateSequentialNumber('INV', runningNumbers);
      renamedNumbers.push({ from: sale.invoiceNumber, to: nextNumber });
    }
    existingNumbers.add(nextNumber);
    runningNumbers.push(nextNumber);
    return {
      ...sale,
      invoiceNumber: nextNumber,
      notes: nextNumber !== sale.invoiceNumber
        ? `${sale.notes ? `${sale.notes} | ` : ''}Re-numbered from ${sale.invoiceNumber} on sync merge`
        : sale.notes,
    };
  });

  return { renumberedSales, renamedNumbers };
}
