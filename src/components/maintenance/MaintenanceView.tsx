import React, { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useApp } from '@/context/AppContext';
import { FocusTrap } from '@/components/ui/FocusTrap';
import { createMaintenanceReceipt, getTechnicianLedger } from '@/services/maintenance';
import { inDateRange } from '@/services/reporting';
import type { MaintenanceReceipt, MaintenanceStatus, PaymentMethod } from '@/types';
import { Wrench, Plus, Search, UserCheck } from 'lucide-react';

export function MaintenanceView({ dateFrom, dateTo }: { dateFrom?: string; dateTo?: string } = {}) {
  const { t, i18n } = useTranslation();
  const isRTL = i18n.language === 'ar';
  const { state, dispatch, showToast } = useApp();
  const currencyLabel = state.data.company.currencySymbol || state.data.company.currency || '';
  const [activeTab, setActiveTab] = useState<'receipts' | 'technicians'>('receipts');
  const [showAddModal, setShowAddModal] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');

  // Form State
  const [customerName, setCustomerName] = useState('');
  const [customerPhone, setCustomerPhone] = useState('');
  const [deviceName, setDeviceName] = useState('');
  const [reportedFault, setReportedFault] = useState('');
  const [expectedCost, setExpectedCost] = useState(0);
  const [depositPaid, setDepositPaid] = useState(0);
  const [technicianName, setTechnicianName] = useState('');
  const [technicianCommission, setTechnicianCommission] = useState(0);
  const [expectedDeliveryDate] = useState(() =>
    new Date(Date.now() + 86400000 * 3).toISOString().split('T')[0]
  );
  const [deliveryTarget, setDeliveryTarget] = useState<MaintenanceReceipt | null>(null);
  const [deliveryFinalCost, setDeliveryFinalCost] = useState(0);
  const [deliveryCollectBalance, setDeliveryCollectBalance] = useState(true);
  const [deliveryPayCommission, setDeliveryPayCommission] = useState(false);
  const [deliveryPaymentMethod, setDeliveryPaymentMethod] = useState<PaymentMethod>('cash');

  const rawReceipts = state.data.maintenanceReceipts || [];
  const receipts = dateFrom && dateTo
    ? rawReceipts.filter(r => inDateRange(r.receivedDate || r.createdAt, dateFrom, dateTo))
    : rawReceipts;
  const technicianLedger = getTechnicianLedger({ ...state.data, maintenanceReceipts: receipts });

  const filteredReceipts = receipts.filter(r =>
    r.customerName.toLowerCase().includes(searchQuery.toLowerCase()) ||
    r.deviceName.toLowerCase().includes(searchQuery.toLowerCase()) ||
    r.receiptNumber.toLowerCase().includes(searchQuery.toLowerCase()) ||
    r.technicianName.toLowerCase().includes(searchQuery.toLowerCase())
  );

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!customerName || !deviceName || !reportedFault) {
      showToast(isRTL ? 'يرجى ملء البيانات الرئيسية لجهاز الصيانة' : 'Please fill in all required maintenance fields', 'error');
      return;
    }

    const { receipt } = createMaintenanceReceipt(state.data, {
      customerName,
      customerPhone,
      deviceName,
      reportedFault,
      expectedCost,
      depositPaid,
      technicianName: technicianName || (isRTL ? 'فني الصيانة' : 'Technician'),
      technicianCommission,
      expectedDeliveryDate,
    });

    dispatch({ type: 'ADD_MAINTENANCE_RECEIPT', payload: receipt });
    showToast(isRTL ? `تمت إضافة فاتورة استلام الصيانة ${receipt.receiptNumber} بنجاح` : `Maintenance receipt ${receipt.receiptNumber} created`, 'success');
    setShowAddModal(false);
    resetForm();
  };

  const resetForm = () => {
    setCustomerName('');
    setCustomerPhone('');
    setDeviceName('');
    setReportedFault('');
    setExpectedCost(0);
    setDepositPaid(0);
    setTechnicianName('');
    setTechnicianCommission(0);
  };

  const handleStatusChange = (receipt: MaintenanceReceipt, status: MaintenanceStatus) => {
    if (status === receipt.status) return;
    if (status === 'delivered') {
      setDeliveryTarget(receipt);
      setDeliveryFinalCost(receipt.expectedCost || 0);
      setDeliveryCollectBalance(true);
      setDeliveryPayCommission(false);
      setDeliveryPaymentMethod('cash');
      return;
    }
    if (status === 'cancelled' && receipt.depositPaid > 0) {
      if (!window.confirm(isRTL
        ? `هل تؤكد إلغاء الإيصال #${receipt.receiptNumber} وردّ العربون (${receipt.depositPaid} ${currencyLabel}) من الخزينة؟`
        : `Confirm cancelling receipt #${receipt.receiptNumber} and refunding deposit (${receipt.depositPaid} ${currencyLabel})?`)) return;
    }
    dispatch({ type: 'UPDATE_MAINTENANCE_STATUS', payload: { id: receipt.id, status } });
    showToast(isRTL ? 'تم تحديث حالة الصيانة بنجاح' : 'Maintenance status updated', 'success');
  };

  const handleConfirmDelivery = (e: React.FormEvent) => {
    e.preventDefault();
    if (!deliveryTarget) return;
    dispatch({
      type: 'UPDATE_MAINTENANCE_STATUS',
      payload: {
        id: deliveryTarget.id,
        status: 'delivered',
        finalCost: Math.max(0, Number(deliveryFinalCost) || 0),
        collectBalance: deliveryCollectBalance,
        payCommission: deliveryPayCommission,
        paymentMethod: deliveryPaymentMethod,
      },
    });
    showToast(isRTL ? 'تم تسليم الجهاز وإثبات التسوية المالية بنجاح' : 'Device delivered and settled', 'success');
    setDeliveryTarget(null);
  };


  return (
    <div className={`p-6 space-y-6 ${isRTL ? 'dir-rtl text-right' : 'dir-ltr text-left'}`}>
      {/* Header */}
      <div className="flex flex-col md:flex-row md:items-center md:justify-between gap-4 bg-card p-6 rounded-2xl border border-border shadow-sm">
        <div className="flex items-center gap-3">
          <div className="p-3 bg-blue-50 dark:bg-blue-950/50 text-blue-600 rounded-xl">
            <Wrench className="w-6 h-6" />
          </div>
          <div>
            <h1 className="text-xl font-bold text-foreground">{isRTL ? 'إدارة الورش والصيانة' : 'Workshop & Maintenance'}</h1>
            <p className="text-sm text-muted-foreground">{isRTL ? 'متابعة فواتير استلام الأجهزة وأجور الفنيين وحالات الإصلاح' : 'Track device repair tickets, technician fees, and repair statuses'}</p>
          </div>
        </div>
        <button
          onClick={() => setShowAddModal(true)}
          className="flex items-center justify-center gap-2 px-4 py-2.5 bg-blue-600 hover:bg-blue-700 text-white rounded-xl font-medium transition"
        >
          <Plus className="w-4 h-4" />
          <span>{isRTL ? 'إصدار فاتورة صيانة جديد' : 'New Maintenance Receipt'}</span>
        </button>
      </div>

      {/* Navigation Tabs */}
      <div className="flex border-b border-border gap-4">
        <button
          onClick={() => setActiveTab('receipts')}
          className={`pb-3 text-sm font-medium border-b-2 transition ${
            activeTab === 'receipts'
              ? 'border-blue-600 text-blue-600'
              : 'border-transparent text-muted-foreground hover:text-foreground'
          }`}
        >
          {isRTL ? 'فواتير الصيانة' : 'Maintenance Receipts'} ({receipts.length})
        </button>
        <button
          onClick={() => setActiveTab('technicians')}
          className={`pb-3 text-sm font-medium border-b-2 transition ${
            activeTab === 'technicians'
              ? 'border-blue-600 text-blue-600'
              : 'border-transparent text-muted-foreground hover:text-foreground'
          }`}
        >
          {isRTL ? 'كشف حساب الفنيين والصنايعية' : 'Technicians Ledger'} ({technicianLedger.length})
        </button>
      </div>

      {activeTab === 'receipts' ? (
        <div className="space-y-4">
          {/* Search bar */}
          <div className="relative">
            <Search className={`w-5 h-5 absolute ${isRTL ? 'right-3' : 'left-3'} top-3 text-muted-foreground`} />
            <input
              type="text"
              placeholder={isRTL ? 'البحث برقم الفاتورة، اسم العميل، اسم الجهاز، أو الفني...' : 'Search by receipt #, customer, device, or technician...'}
              value={searchQuery}
              onChange={e => setSearchQuery(e.target.value)}
              className={`w-full ${isRTL ? 'pr-10 pl-4' : 'pl-10 pr-4'} py-2.5 border border-border bg-card rounded-xl focus:ring-2 focus:ring-blue-500 outline-none text-sm`}
            />
          </div>

          {/* Receipts Table */}
          <div className="bg-card rounded-2xl border border-border overflow-hidden shadow-sm">
            <div className="overflow-x-auto">
              <table className={`w-full ${isRTL ? 'text-right' : 'text-left'} text-sm`}>
                <thead className="bg-muted/50 text-muted-foreground border-b border-border">
                  <tr>
                    <th className="p-4 font-semibold">{isRTL ? 'رقم الفاتورة' : 'Receipt #'}</th>
                    <th className="p-4 font-semibold">{t('common.customer')}</th>
                    <th className="p-4 font-semibold">{isRTL ? 'الجهاز والعطل' : 'Device & Fault'}</th>
                    <th className="p-4 font-semibold">{isRTL ? 'الفني المسؤول' : 'Technician'}</th>
                    <th className="p-4 font-semibold">{isRTL ? 'التكلفة والمدفوع' : 'Cost & Deposit'}</th>
                    <th className="p-4 font-semibold">{t('common.status')}</th>
                    <th className="p-4 font-semibold">{isRTL ? 'تغيير الحالة' : 'Update Status'}</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border">
                  {filteredReceipts.length === 0 ? (
                    <tr>
                      <td colSpan={7} className="p-8 text-center text-muted-foreground">
                        {isRTL ? 'لا توجد فواتير صيانة مطابقة للبحث' : 'No matching maintenance receipts'}
                      </td>
                    </tr>
                  ) : (
                    filteredReceipts.map(r => (
                      <tr key={r.id} className="hover:bg-muted/30 transition">
                        <td className="p-4 font-semibold text-primary font-mono">{r.receiptNumber}</td>
                        <td className="p-4">
                          <div className="font-medium text-foreground">{r.customerName}</div>
                          <div className="text-xs text-muted-foreground">{r.customerPhone}</div>
                        </td>
                        <td className="p-4">
                          <div className="font-medium text-foreground">{r.deviceName}</div>
                          <div className="text-xs text-rose-600">{isRTL ? 'العطل' : 'Fault'}: {r.reportedFault}</div>
                        </td>
                        <td className="p-4 text-muted-foreground">{r.technicianName}</td>
                        <td className="p-4">
                          <div className="text-foreground font-medium font-mono">{r.expectedCost} {currencyLabel}</div>
                          <div className="text-xs text-emerald-600 font-mono">{isRTL ? 'العربون' : 'Deposit'}: {r.depositPaid} {currencyLabel}</div>
                        </td>
                        <td className="p-4"><span className="rounded-full bg-muted px-2 py-1 text-xs text-foreground">{t(`maintenance.status.${r.status === 'under_inspection' ? 'inspecting' : r.status}`)}</span></td>
                        <td className="p-4">
                          <select
                            value={r.status}
                            disabled={r.status === 'delivered' || r.status === 'cancelled'}
                            onChange={e => handleStatusChange(r, e.target.value as MaintenanceStatus)}
                            className="bg-background border border-border rounded-lg px-2.5 py-1 text-xs focus:outline-none disabled:opacity-60"
                          >
                            <option value="received">{t('maintenance.status.received')}</option>
                            <option value="under_inspection">{t('maintenance.status.inspecting')}</option>
                            <option value="ready">{t('maintenance.status.ready')}</option>
                            <option value="delivered">{t('maintenance.status.delivered')}</option>
                            <option value="cancelled">{t('maintenance.status.cancelled')}</option>
                          </select>
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      ) : (
        /* Technicians Ledger Tab */
        <div className="bg-card rounded-2xl border border-border p-6 shadow-sm space-y-4">
          <h2 className="text-lg font-bold text-foreground flex items-center gap-2">
            <UserCheck className="w-5 h-5 text-blue-600" />
            <span>{isRTL ? 'كشف حساب أجور وعمولات الفنيين والصنايعية' : 'Technicians Wages & Commissions'}</span>
          </h2>

          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
            {technicianLedger.map(tech => (
              <div key={tech.technicianName} className="bg-muted/30 p-4 rounded-xl border border-border space-y-2">
                <div className="font-bold text-foreground text-base">{tech.technicianName}</div>
                <div className="flex justify-between text-sm text-muted-foreground">
                  <span>{t('maintenance.totalDevices')}:</span>
                  <span className="font-semibold">{tech.totalJobs}</span>
                </div>
                <div className="flex justify-between text-sm text-muted-foreground">
                  <span>{t('maintenance.completedDevices')}:</span>
                  <span className="font-semibold text-emerald-600">{tech.completedJobs}</span>
                </div>
                <div className="flex justify-between text-sm pt-2 border-t border-border font-bold text-primary">
                  <span>{t('maintenance.totalDue')}:</span>
                  <span>{tech.totalCommissions} {currencyLabel}</span>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Add Maintenance Modal */}
      {showAddModal && (
        <FocusTrap>
        <div className="fixed inset-0 bg-black/40 backdrop-blur-sm z-50 flex items-center justify-center p-4">
          <div className={`bg-card text-foreground border border-border rounded-2xl max-w-lg w-full p-6 shadow-xl space-y-4 ${isRTL ? 'text-right' : 'text-left'}`}>
            <h3 className="text-lg font-bold border-b border-border pb-3">{isRTL ? 'إصدار فاتورة استلام صيانة جديدة' : 'New Maintenance Receipt'}</h3>

            <form onSubmit={handleSubmit} className="space-y-3 text-sm">
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-muted-foreground font-medium mb-1">{isRTL ? 'اسم العميل *' : 'Customer Name *'}</label>
                  <input
                    type="text"
                    required
                    value={customerName}
                    onChange={e => setCustomerName(e.target.value)}
                    className="w-full border border-border bg-background rounded-lg p-2 text-sm"
                  />
                </div>
                <div>
                  <label className="block text-muted-foreground font-medium mb-1">{isRTL ? 'هاتف العميل' : 'Customer Phone'}</label>
                  <input
                    type="text"
                    value={customerPhone}
                    onChange={e => setCustomerPhone(e.target.value)}
                    className="w-full border border-border bg-background rounded-lg p-2 text-sm"
                  />
                </div>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-muted-foreground font-medium mb-1">{isRTL ? 'اسم الجهاز والنوع *' : 'Device & Model *'}</label>
                  <input
                    type="text"
                    required
                    placeholder={isRTL ? 'مثال: لاب توب ديل G15' : 'e.g. Dell G15 Laptop'}
                    value={deviceName}
                    onChange={e => setDeviceName(e.target.value)}
                    className="w-full border border-border bg-background rounded-lg p-2 text-sm"
                  />
                </div>
                <div>
                  <label className="block text-muted-foreground font-medium mb-1">{isRTL ? 'الفني المسؤول' : 'Assigned Technician'}</label>
                  <input
                    type="text"
                    placeholder={isRTL ? 'اسم الفني' : 'Technician name'}
                    value={technicianName}
                    onChange={e => setTechnicianName(e.target.value)}
                    className="w-full border border-border bg-background rounded-lg p-2 text-sm"
                  />
                </div>
              </div>

              <div>
                <label className="block text-muted-foreground font-medium mb-1">{isRTL ? 'العطل المُبلَّغ عنه *' : 'Reported Fault *'}</label>
                <textarea
                  required
                  rows={2}
                  value={reportedFault}
                  onChange={e => setReportedFault(e.target.value)}
                  className="w-full border border-border bg-background rounded-lg p-2 text-sm"
                />
              </div>

              <div className="grid grid-cols-3 gap-3">
                <div>
                  <label className="block text-muted-foreground font-medium mb-1">{isRTL ? 'التكلفة التقديرية' : 'Estimated Cost'}</label>
                  <input
                    type="number"
                    min={0}
                    value={expectedCost}
                    onChange={e => setExpectedCost(parseFloat(e.target.value) || 0)}
                    className="w-full border border-border bg-background rounded-lg p-2 text-sm font-mono"
                  />
                </div>
                <div>
                  <label className="block text-muted-foreground font-medium mb-1">{isRTL ? 'العربون المدفوع' : 'Deposit Paid'}</label>
                  <input
                    type="number"
                    min={0}
                    value={depositPaid}
                    onChange={e => setDepositPaid(parseFloat(e.target.value) || 0)}
                    className="w-full border border-border bg-background rounded-lg p-2 text-sm font-mono"
                  />
                </div>
                <div>
                  <label className="block text-muted-foreground font-medium mb-1">{isRTL ? 'عمولة الفني' : 'Technician Commission'}</label>
                  <input
                    type="number"
                    min={0}
                    value={technicianCommission}
                    onChange={e => setTechnicianCommission(parseFloat(e.target.value) || 0)}
                    className="w-full border border-border bg-background rounded-lg p-2 text-sm font-mono"
                  />
                </div>
              </div>

              <div className="flex justify-end gap-2 pt-4 border-t border-border">
                <button
                  type="button"
                  onClick={() => setShowAddModal(false)}
                  className="px-4 py-2 text-muted-foreground bg-muted rounded-lg hover:bg-accent"
                >
                  {t('common.cancel')}
                </button>
                <button type="submit" className="px-4 py-2 text-white bg-blue-600 rounded-lg">
                  {t('common.save')}
                </button>
              </div>
            </form>
          </div>
        </div>
        </FocusTrap>
      )}

      {deliveryTarget && (
        <FocusTrap>
        <div role="dialog" aria-modal="true" className="fixed inset-0 bg-black/40 backdrop-blur-sm z-50 flex items-center justify-center p-4">
          <div className={`bg-card text-foreground border border-border rounded-2xl max-w-md w-full p-6 shadow-xl space-y-4 ${isRTL ? 'text-right' : 'text-left'}`}>
            <h3 className="text-lg font-bold">{isRTL ? 'تسوية تسليم الصيانة' : 'Settle Maintenance Delivery'} #{deliveryTarget.receiptNumber}</h3>
            <form onSubmit={handleConfirmDelivery} className="space-y-3 text-sm">
              <div>
                <label className="block text-muted-foreground font-medium mb-1">{isRTL ? 'التكلفة النهائية للصيانة' : 'Final Repair Cost'}</label>
                <input
                  type="number"
                  min={0}
                  step="0.01"
                  value={deliveryFinalCost}
                  onChange={e => setDeliveryFinalCost(parseFloat(e.target.value) || 0)}
                  className="w-full border border-border bg-background rounded-lg p-2 font-mono"
                />
              </div>
              <div className="bg-muted/40 rounded-lg p-3 text-xs space-y-1">
                <div className="flex justify-between"><span>{isRTL ? 'العربون المدفوع مسبقاً:' : 'Prior Deposit:'}</span><span className="font-mono">{deliveryTarget.depositPaid} {currencyLabel}</span></div>
                <div className="flex justify-between font-bold text-primary"><span>{isRTL ? 'المتبقي / المرتجع عند التسليم:' : 'Balance / Refund Due:'}</span><span className="font-mono">{Math.round((deliveryFinalCost - deliveryTarget.depositPaid) * 100) / 100} {currencyLabel}</span></div>
              </div>
              <label className="flex items-center gap-2 cursor-pointer">
                <input type="checkbox" checked={deliveryCollectBalance} onChange={e => setDeliveryCollectBalance(e.target.checked)} />
                <span>{isRTL ? 'تحصيل المبلغ المتبقي فوراً عند التسليم' : 'Collect remaining balance immediately on delivery'}</span>
              </label>
              {deliveryCollectBalance && deliveryFinalCost > deliveryTarget.depositPaid && (
                <div>
                  <label className="block text-muted-foreground font-medium mb-1">{isRTL ? 'وسيلة التحصيل' : 'Collection Method'}</label>
                  <select value={deliveryPaymentMethod} onChange={e => setDeliveryPaymentMethod(e.target.value as PaymentMethod)} className="w-full border border-border bg-background rounded-lg p-2">
                    <option value="cash">{t('common.cash')}</option>
                    <option value="card">{t('common.card')}</option>
                    <option value="wallet">{t('common.wallet')}</option>
                  </select>
                </div>
              )}
              {(deliveryTarget.technicianCommission || 0) > 0 && (
                <label className="flex items-center gap-2 cursor-pointer">
                  <input type="checkbox" checked={deliveryPayCommission} onChange={e => setDeliveryPayCommission(e.target.checked)} />
                  <span>{isRTL ? `صرف عمولة الفني (${deliveryTarget.technicianCommission} ${currencyLabel}) من الخزينة الآن` : `Pay technician commission (${deliveryTarget.technicianCommission} ${currencyLabel}) from safe now`}</span>
                </label>
              )}
              <div className="flex justify-end gap-2 pt-3 border-t border-border">
                <button type="button" onClick={() => setDeliveryTarget(null)} className="px-4 py-2 text-muted-foreground bg-muted rounded-lg">{t('common.cancel')}</button>
                <button type="submit" className="px-4 py-2 text-white bg-emerald-600 hover:bg-emerald-700 rounded-lg font-bold">{isRTL ? 'تأكيد التسليم والترحيل' : 'Confirm Delivery & Post'}</button>
              </div>
            </form>
          </div>
        </div>
        </FocusTrap>
      )}
    </div>
  );
}
