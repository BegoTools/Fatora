import { describe, expect, it, vi, beforeEach } from 'vitest';
import * as XLSX from 'xlsx';
import { getDefaultState } from '@/db';
import type { SaleInvoice } from '@/types';
import { recalcCustomerBalances } from '@/context/AppContext';
import { buildCustomerStatement } from './customerStatement';
import { formatChartAmount, inDateRange } from './reporting';
import { exportSalesReport, exportTableReport } from './exportReports';
import { saveFile } from './saveFile';

vi.mock('./saveFile', () => ({ saveFile: vi.fn().mockResolvedValue(true) }));
const sale = (total: number, paid: number, lifecycleStatus: SaleInvoice['lifecycleStatus'] = 'posted'): SaleInvoice => ({
  id: `s${total}`, invoiceNumber: `INV-${total}`, customerId: 'c', customerName: 'Test', items: [], subtotal: total, total, paid,
  remaining: total - paid, discount: 0, paymentMethod: 'credit', paymentStatus: 'partial', lifecycleStatus,
  notes: '', extraCharges: [], createdAt: '2026-09-27T23:59:59.999Z', createdBy: 'test',
});

describe('statement and report regressions', () => {
  beforeEach(() => vi.clearAllMocks());
  it('reproduces the screenshot: drafts affect neither balance nor statement; posting yields 223', () => {
    const data = getDefaultState();
    data.customers = [{ id: 'c', name: 'Test', nameAr: 'Test', phone: '', email: '', address: '', balance: 0, creditLimit: 0, isActive: true, createdAt: '' }];
    data.salesInvoices = [sale(143, 0, 'draft'), sale(130, 50, 'approved')];
    expect(buildCustomerStatement(data, 'c')).toEqual([]);
    expect(recalcCustomerBalances(data).customers[0].balance).toBe(0);
    data.salesInvoices.forEach(inv => { inv.lifecycleStatus = 'posted'; });
    expect(buildCustomerStatement(data, 'c').map(row => row.balance)).toEqual([143, 223]);
    expect(recalcCustomerBalances(data).customers[0].balance).toBe(223);
  });
  it('includes cash refunds, negative exchanges, vouchers, adjustments and tax-inclusive notes', () => {
    const data = getDefaultState();
    data.salesInvoices = [sale(200, 50)];
    data.returns = [{ id: 'r', returnNumber: 'R1', originalInvoiceId: 's200', originalInvoiceNumber: 'INV-200', customerId: 'c', customerName: 'Test', items: [], total: 40, refund: 15, notes: '', createdAt: '2026-09-28', createdBy: 'test' }];
    data.exchanges = [{ id: 'e', exchangeNumber: 'E1', originalInvoiceId: 's200', originalInvoiceNumber: 'INV-200', customerId: 'c', customerName: 'Test', returnedItems: [], newItems: [], returnedTotal: 30, newTotal: 10, priceDifference: -20, paid: -5, notes: '', createdAt: '2026-09-29', createdBy: 'test' }];
    data.customerAdjustments = [{ id: 'a', customerId: 'c', amount: 5, reason: 'adjust', createdAt: '2026-09-30', createdBy: 'test' }];
    data.customerTransactions = [{ id: 'p', customerId: 'c', type: 'payment', amount: 10, direction: 'credit', createdAt: '2026-10-01', createdBy: 'test' }];
    data.creditDebitNotes = [{ id: 'n', number: 'CN1', direction: 'credit', partyType: 'customer', partyId: 'c', partyName: 'Test', reason: 'credit', amount: 10, totalInclTax: 11.4, createdAt: '2026-10-02', createdBy: 'test' }];
    const rows = buildCustomerStatement(data, 'c');
    expect(rows.at(-1)?.balance).toBe(93.6);
    expect(rows.filter(r => inDateRange(r.date, '2026-10-01', '2026-10-02'))[0].balance).toBe(105);
  });
  it('keeps the last millisecond of the end date and readable sub-thousand chart ticks', () => {
    expect(inDateRange('2026-09-27T23:59:59.999Z', '2026-09-27', '2026-09-27')).toBe(true);
    expect(inDateRange('2026-09-28T00:00:00Z', '', '2026-09-27')).toBe(false);
    expect([0, 125, 250, 500, 1250].map(formatChartAmount)).toEqual(['0', '125', '250', '500', '1.3k']);
  });
  it('exports only posted invoices in a real readable XLSX workbook', async () => {
    await exportSalesReport([sale(143, 0), sale(130, 50), sale(999, 0, 'draft'), sale(888, 0, 'reversed')], { from: '2026-09-27', to: '2026-09-27' });
    const blob = vi.mocked(saveFile).mock.calls[0][0];
    const wb = XLSX.read(await blob.arrayBuffer());
    const rows = XLSX.utils.sheet_to_json(wb.Sheets[wb.SheetNames[0]]);
    expect(rows).toHaveLength(2);
    expect(JSON.stringify(rows)).toContain('INV-143');
    expect(JSON.stringify(rows)).not.toContain('INV-999');
  });
  it('preserves the selected report and numeric amounts instead of exporting unrelated debts', async () => {
    await exportTableReport({ title: 'Payroll', columns: ['Employee', 'Net salary'], rows: [['Test employee', 1500]] }, 'hr.xlsx');
    const wb = XLSX.read(await vi.mocked(saveFile).mock.calls[0][0].arrayBuffer());
    expect(XLSX.utils.sheet_to_json(wb.Sheets.Report, { header: 1 })).toContainEqual(['Test employee', 1500]);
  });
});
