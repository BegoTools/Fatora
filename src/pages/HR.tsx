import { displayLocale } from '@/lib/displayLocale';
import { businessDay, toLocalDateKey } from '@/services/reporting';
import { useState, useMemo, useEffect, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { toast } from 'sonner';
import { Plus, Search, Edit2, Trash2, Clock, CheckCircle, XCircle, AlertCircle, Calendar, DollarSign, Users, ChevronLeft, ChevronRight, Link2, Unlink, UserPlus, KeyRound } from 'lucide-react';

import { hasEmployeeReferences, useApp } from '@/context/AppContext';
import { useAuth } from '@/context/AuthContext';
import { generateId } from '@/db';
import * as authService from '@/services/auth';
import { canTriggerAdvanceRepay, canTriggerPayrollPay } from '@/services/hrGuards';
import { isTreasuryAccountLocked } from '@/services/treasuryControls';
import { isValidEmail, isValidPhone } from '@/lib/validation';
import { round2 } from '@/lib/money';
import type { Employee, AttendanceRecord, PayrollRecord, EmployeeAdvance, User, UserRole } from '@/types';
import { PageHeader } from '@/components/ui/PageHeader';
import { StatCard } from '@/components/ui/StatCard';
import { StatusBadge } from '@/components/ui/StatusBadge';
import { StateFeedback } from '@/components/ui/StateFeedback';
import { CodeToken } from '@/components/ui/CodeToken';
import { Button } from '@/components/ui/button';
import { ModalShell } from '@/components/ui/ModalShell';

const ATTENDANCE_TOAST_ID = 'hr-attendance-saved';

export function HR() {
  const { t, i18n } = useTranslation();
  const isRTL = i18n.language === 'ar';
  const { state, dispatch, tryCommit } = useApp();
  const { roles, can } = useAuth();
  const { employees, attendanceRecords, payrollRecords, employeeAdvances } = state.data;

  const [view, setView] = useState<'employees' | 'attendance' | 'payroll' | 'advances'>('employees');
  const [searchQuery, setSearchQuery] = useState('');
  const [showEmployeeModal, setShowEmployeeModal] = useState(false);
  const [editingEmployee, setEditingEmployee] = useState<Employee | null>(null);
  const [currentPage, setCurrentPage] = useState(1);
  const itemsPerPage = 8;

  const [users, setUsers] = useState<User[]>([]);
  const [newUserPassword, setNewUserPassword] = useState('');
  const [newUserRole, setNewUserRole] = useState<UserRole>('cashier');

  const [employeeForm, setEmployeeForm] = useState<Partial<Employee>>({
    employeeNumber: '', name: '', nameAr: '', phone: '', email: '', address: '',
    jobTitle: '', department: '', hireDate: '', salary: 0, commissionRate: 0, isActive: true,
  });

  useEffect(() => {
    void authService.listAccounts().then(setUsers);
  }, []);

  const roleLabel = (roleId?: string) =>
    (roles.find(r => r.id === roleId)?.name) || (roles.find(r => r.id === roleId)?.nameAr) || roleId || t('hr.noAccount');
  const linkedUser = (userId?: string) => users.find(u => u.id === userId);
  const availableUsers = users.filter(u => !employees.some(e => e.userId === u.id && e.id !== editingEmployee?.id));

  const [selectedDate, setSelectedDate] = useState(() => toLocalDateKey());
  const [editingAttendance, setEditingAttendance] = useState<AttendanceRecord | null>(null);
  const [selectedMonth, setSelectedMonth] = useState(new Date().getMonth());
  const [selectedYear, setSelectedYear] = useState(new Date().getFullYear());
  const payingPayrollRef = useRef<Set<string>>(new Set());
  const [payingPayrollIds, setPayingPayrollIds] = useState<Set<string>>(() => new Set());
  const repayingAdvanceRef = useRef<Set<string>>(new Set());
  const [repayingAdvanceIds, setRepayingAdvanceIds] = useState<Set<string>>(() => new Set());

  const formatCurrency = (val: number) => `${round2(val || 0).toLocaleString(displayLocale(isRTL), { minimumFractionDigits: 2, maximumFractionDigits: 2 })} ${state.data.company.currencySymbol}`;

  const filteredEmployees = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return employees;
    return employees.filter(e =>
      e.name.toLowerCase().includes(q) ||
      (e.nameAr || '').toLowerCase().includes(q) ||
      (e.employeeNumber || '').toLowerCase().includes(q),
    );
  }, [employees, searchQuery]);

  const totalPages = Math.ceil(filteredEmployees.length / itemsPerPage);
  const paginatedEmployees = filteredEmployees.slice((currentPage - 1) * itemsPerPage, currentPage * itemsPerPage);

  const todayAttendance = attendanceRecords.filter(a => a.date === selectedDate);

  const monthNames = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];

  const handleSaveEmployee = () => {
    const cleanName = (employeeForm.name || '').trim();
    const cleanNameAr = (employeeForm.nameAr || '').trim() || cleanName;
    const cleanEmpNo = (employeeForm.employeeNumber || '').trim();
    const salary = Number(employeeForm.salary ?? 0);
    const commissionRate = Number(employeeForm.commissionRate ?? 0);

    if (!cleanName || !cleanEmpNo) {
      toast.error(isRTL ? 'الاسم والرقم الوظيفي مطلوبان.' : 'Employee name and employee number are required.');
      return;
    }
    const dupNo = employees.some(e => e.id !== editingEmployee?.id && (e.employeeNumber || '').trim().toLowerCase() === cleanEmpNo.toLowerCase());
    if (dupNo) {
      toast.error(isRTL ? 'الرقم الوظيفي مسجل لموظف آخر بالفعل.' : 'Employee number is already assigned to another employee.');
      return;
    }
    if (!Number.isFinite(salary) || salary <= 0) {
      toast.error(isRTL ? 'الراتب الأساسي يجب أن يكون أكبر من صفر.' : 'Base salary must be greater than zero.');
      return;
    }
    if (!Number.isFinite(commissionRate) || commissionRate < 0 || commissionRate > 100) {
      toast.error(isRTL ? 'نسبة العمولة يجب أن تكون بين 0 و 100.' : 'Commission rate must be between 0 and 100.');
      return;
    }
    if (!isValidPhone(employeeForm.phone || '')) {
      toast.error(isRTL ? 'رقم هاتف الموظف غير صالح.' : 'Invalid phone number.');
      return;
    }
    if (!isValidEmail(employeeForm.email || '')) {
      toast.error(isRTL ? 'البريد الإلكتروني للموظف غير صالح.' : 'Invalid email address.');
      return;
    }

    const payload = {
      ...employeeForm,
      employeeNumber: cleanEmpNo,
      name: cleanName,
      nameAr: cleanNameAr,
      salary: round2(salary),
      commissionRate: round2(commissionRate),
    };
    const saved = editingEmployee
      ? dispatch({ type: 'UPDATE_EMPLOYEE', payload: { ...editingEmployee, ...payload } as Employee })
      : dispatch({ type: 'ADD_EMPLOYEE', payload: { ...payload, id: generateId('emp'), createdAt: new Date().toISOString() } as Employee });
    if (!saved) return;
    setShowEmployeeModal(false);
    setEditingEmployee(null);
    setNewUserPassword('');
    toast.success(t('notifications.saved'));
  };

  const handleLinkUser = (userId: string) => {
    setEmployeeForm({ ...employeeForm, userId });
  };

  const handleUnlinkUser = () => {
    setEmployeeForm({ ...employeeForm, userId: undefined });
  };

  const handleCreateAndLinkUser = async () => {
    if (newUserPassword.length < 8) { toast.warning(t('settings.errWeakPassword')); return; }
    if (!employeeForm.email) { toast.warning(t('settings.errInvalidFields')); return; }
    const res = await authService.adminCreateAccount(
      employeeForm.name || employeeForm.nameAr || t('hr.newEmployee'),
      employeeForm.email,
      newUserPassword,
      newUserRole,
    );
    if (!res.ok) {
      toast.error(res.error === 'email_exists' ? t('settings.errEmailExists')
        : res.error === 'weak_password' ? t('settings.errWeakPassword')
          : res.error === 'forbidden' ? t('settings.errForbidden')
            : t('settings.errInvalidFields'));
      return;
    }
    if (res.user) {
      setUsers(prev => [...prev, res.user!]);
      setEmployeeForm({ ...employeeForm, userId: res.user.id });
    }
    setNewUserPassword('');
  };

  const [showAdvanceModal, setShowAdvanceModal] = useState(false);
  const [editingAdvance, setEditingAdvance] = useState<EmployeeAdvance | null>(null);
  const [advanceForm, setAdvanceForm] = useState<Partial<EmployeeAdvance>>({
    employeeId: '', date: businessDay(state.data), amount: 0, reason: '', repaidAmount: 0, notes: '',
  });

  const outstandingAdvances = round2(
    employeeAdvances
      .filter(a => a.status !== 'repaid')
      .reduce((s, a) => s + (a.amount - (a.repaidAmount || 0)), 0),
  );

  const advanceStatusOf = (a: EmployeeAdvance): EmployeeAdvance['status'] => {
    if ((a.repaidAmount || 0) >= a.amount) return 'repaid';
    if ((a.repaidAmount || 0) > 0) return 'partial';
    return 'pending';
  };

  const openAddAdvance = () => {
    setEditingAdvance(null);
    setAdvanceForm({ employeeId: employees[0]?.id || '', date: businessDay(state.data), amount: 0, reason: '', repaidAmount: 0, notes: '' });
    setShowAdvanceModal(true);
  };

  const openEditAdvance = (a: EmployeeAdvance) => {
    setEditingAdvance(a);
    setAdvanceForm({ ...a });
    setShowAdvanceModal(true);
  };

  const getActiveUnlockedSafe = () => {
    const safe = state.data.treasuryAccounts.find(
      account => account.type === 'safe' && account.isActive && (!state.data.activeBranchId || !account.branchId || account.branchId === state.data.activeBranchId),
    );
    if (!safe || isTreasuryAccountLocked(state.data, safe.id)) return null;
    return safe;
  };

  const handleSaveAdvance = () => {
    const amount = Number(advanceForm.amount ?? 0);
    const repaid = Number(advanceForm.repaidAmount ?? 0);
    if (!advanceForm.employeeId) {
      toast.error(isRTL ? 'اختر الموظف أولاً.' : 'Please select an employee.');
      return;
    }
    if (!Number.isFinite(amount) || amount <= 0) {
      toast.error(isRTL ? 'مبلغ السلفة يجب أن يكون أكبر من صفر.' : 'Advance amount must be greater than zero.');
      return;
    }
    if (!Number.isFinite(repaid) || repaid < 0 || repaid > amount) {
      toast.error(isRTL ? 'المبلغ المسدد لا يمكن أن يتجاوز إجمالي السلفة أو يكون سالباً.' : 'Repaid amount must be between 0 and advance amount.');
      return;
    }
    const safe = getActiveUnlockedSafe();
    if (!safe) {
      toast.error(isRTL ? 'الخزينة النشطة غير متاحة أو مغلقة لإغلاق الوردية.' : 'Active safe is unavailable or locked for a closed shift.');
      return;
    }
    const netOutflow = round2(amount - repaid);
    if (!editingAdvance && netOutflow > 0 && safe.balance < netOutflow) {
      toast.error(isRTL ? `رصيد الخزينة (${formatCurrency(safe.balance)}) غير كافٍ لصرف السلفة.` : `Insufficient safe balance (${formatCurrency(safe.balance)}) for this advance.`);
      return;
    }
    const emp = employees.find(e => e.id === advanceForm.employeeId);
    const normalized = { ...advanceForm, amount: round2(amount), repaidAmount: round2(repaid) } as EmployeeAdvance;
    const status = advanceStatusOf(normalized);
    const saved = editingAdvance
      ? dispatch({ type: 'UPDATE_EMPLOYEE_ADVANCE', payload: { ...editingAdvance, ...normalized, employeeName: emp?.name || '', status } as EmployeeAdvance })
      : dispatch({ type: 'ADD_EMPLOYEE_ADVANCE', payload: { ...normalized, id: generateId('adv'), employeeName: emp?.name || '', status, createdAt: new Date().toISOString() } as EmployeeAdvance });
    if (!saved) return;
    setShowAdvanceModal(false);
    setEditingAdvance(null);
    toast.success(t('notifications.saved'));
  };

  const handleDeleteAdvance = (id: string) => {
    if (confirm(t('notifications.confirmDelete'))) {
      if (!dispatch({ type: 'DELETE_EMPLOYEE_ADVANCE', payload: id })) return;
      toast.success(isRTL ? 'تم حذف السلفة.' : 'Advance deleted.');
    }
  };

  const handleRepayAdvance = (a: EmployeeAdvance) => {
    if (!canTriggerAdvanceRepay(can('hr', 'edit'), a.status, repayingAdvanceRef.current, a.id)) return;
    repayingAdvanceRef.current.add(a.id);
    setRepayingAdvanceIds(new Set(repayingAdvanceRef.current));
    try {
      const safe = getActiveUnlockedSafe();
      if (!safe) {
        toast.error(isRTL ? 'الخزينة النشطة غير متاحة أو مغلقة لإغلاق الوردية.' : 'Active safe is unavailable or locked for a closed shift.');
        return;
      }
      const remaining = round2(a.amount - (a.repaidAmount || 0));
      const safeLabel = isRTL ? safe.nameAr : safe.name;
      const confirmed = window.confirm(
        isRTL
          ? `تسجيل سداد سلفة بمبلغ ${formatCurrency(remaining)} إلى ${safeLabel}؟`
          : `Confirm advance repayment of ${formatCurrency(remaining)} into ${safeLabel}?`,
      );
      if (!confirmed) return;
      if (!dispatch({ type: 'UPDATE_EMPLOYEE_ADVANCE', payload: { ...a, repaidAmount: a.amount, status: 'repaid' } as EmployeeAdvance })) return;
      toast.success(isRTL ? `تم تسجيل سداد السلفة (${formatCurrency(remaining)}).` : `Advance repaid (${formatCurrency(remaining)}).`);
    } finally {
      repayingAdvanceRef.current.delete(a.id);
      setRepayingAdvanceIds(new Set(repayingAdvanceRef.current));
    }
  };

  const handleCheckIn = (employeeId: string) => {
    const today = toLocalDateKey();
    if (selectedDate > today) {
      toast.error(isRTL ? 'لا يمكن تسجيل حضور لتاريخ مستقبلي.' : 'Cannot record attendance for a future date.', {
        id: ATTENDANCE_TOAST_ID,
      });
      return;
    }
    const emp = employees.find(e => e.id === employeeId);
    const empLabel = emp ? (isRTL ? (emp.nameAr || emp.name) : (emp.name || emp.nameAr)) : '';
    const existing = todayAttendance.find(a => a.employeeId === employeeId);
    const saved = existing
      ? dispatch({ type: 'UPDATE_ATTENDANCE', payload: { ...existing, checkIn: new Date().toTimeString().substring(0, 5) } })
      : dispatch({
          type: 'ADD_ATTENDANCE',
          payload: {
            id: generateId('att'), employeeId, employeeName: emp?.name || '',
            date: selectedDate, checkIn: new Date().toTimeString().substring(0, 5), checkOut: '',
            status: 'present', notes: '',
          },
        });
    if (!saved) return;
    toast.success(t('notifications.saved'), {
      id: ATTENDANCE_TOAST_ID,
      description: empLabel ? `${empLabel} — ${t('hr.checkIn')}` : undefined,
    });
  };

  const handleCheckOut = (employeeId: string) => {
    const existing = todayAttendance.find(a => a.employeeId === employeeId);
    if (existing) {
      const emp = employees.find(e => e.id === employeeId);
      const empLabel = emp ? (isRTL ? (emp.nameAr || emp.name) : (emp.name || emp.nameAr)) : existing.employeeName;
      if (!dispatch({ type: 'UPDATE_ATTENDANCE', payload: { ...existing, checkOut: new Date().toTimeString().substring(0, 5) } })) return;
      toast.success(t('notifications.saved'), {
        id: ATTENDANCE_TOAST_ID,
        description: empLabel ? `${empLabel} — ${t('hr.checkOut')}` : undefined,
      });
    }
  };

  const handleDeleteAttendance = (record: AttendanceRecord) => {
    if (!window.confirm(t('notifications.confirmDelete'))) return;
    if (!dispatch({ type: 'DELETE_ATTENDANCE', payload: record.id })) return;
    toast.success(isRTL ? 'تم حذف سجل الحضور.' : 'Attendance record deleted.', {
      id: ATTENDANCE_TOAST_ID,
    });
  };

  const handleSaveAttendanceEdit = () => {
    if (!editingAttendance) return;
    if (!dispatch({ type: 'UPDATE_ATTENDANCE', payload: editingAttendance })) return;
    setEditingAttendance(null);
    toast.success(t('notifications.saved'), {
      id: ATTENDANCE_TOAST_ID,
    });
  };

  const getStatusIcon = (status: string) => {
    switch (status) {
      case 'present': return <CheckCircle size={16} className="text-emerald-600 dark:text-emerald-400" />;
      case 'absent': return <XCircle size={16} className="text-red-600 dark:text-red-400" />;
      case 'late': return <AlertCircle size={16} className="text-amber-600 dark:text-amber-400" />;
      case 'unrecorded':
      default: return <Clock size={16} className="text-muted-foreground" />;
    }
  };

  const handleGeneratePayroll = () => {
    const generated: string[] = [];
    const monthPrefix = `${selectedYear}-${String(selectedMonth + 1).padStart(2, '0')}`;
    const insuranceRate = Math.max(0, Number(state.data.company.socialInsuranceRate ?? 8));
    const commissionBasis = state.data.company.commissionBasis ?? 'sales';
    for (const emp of employees) {
      const existing = payrollRecords.find(p => p.employeeId === emp.id && p.month === monthNames[selectedMonth] && p.year === selectedYear);
      if (!existing && emp.isActive) {
        const baseSalary = emp.salary || 0;
        const commissionRate = emp.commissionRate || 0;
        const isEmpSale = (doc: { createdById?: string; createdBy?: string }) =>
          (emp.userId && doc.createdById === emp.userId) || doc.createdById === emp.id || doc.createdBy === emp.name || doc.createdBy === emp.nameAr;
        let commissionBase = baseSalary;
        if (commissionBasis === 'sales') {
          const empSales = (state.data.salesInvoices || []).filter(
            inv => (inv.lifecycleStatus || 'posted') === 'posted' && (inv.businessDate || inv.postedAt || inv.createdAt).startsWith(monthPrefix) && isEmpSale(inv),
          );
          const empSaleIds = new Set(empSales.map(s => s.id));
          const grossSales = empSales.reduce((sum, inv) => sum + Math.max(0, (inv.total || 0) - (inv.taxAmount || 0)), 0);
          const empReturns = (state.data.returns || [])
            .filter(r => r.createdAt.startsWith(monthPrefix) && (isEmpSale(r) || (r.originalInvoiceId && empSaleIds.has(r.originalInvoiceId))))
            .reduce((sum, r) => sum + Math.max(0, (r.total || 0) - (r.taxAmount || 0)), 0);
          commissionBase = Math.max(0, round2(grossSales - empReturns));
        }
        const commission = round2(commissionBase * (commissionRate / 100));
        const socialInsurance = round2(baseSalary * (insuranceRate / 100));

        const safeAttendance = attendanceRecords || [];
        const absentDays = safeAttendance.filter(
          a => a.employeeId === emp.id &&
               a.date.startsWith(monthPrefix) &&
               a.status === 'absent'
        ).length;
        const deductions = round2(absentDays * (baseSalary / 30));

        const openAdvance = round2(
          (state.data.employeeAdvances || [])
            .filter(a => a.employeeId === emp.id && a.status !== 'repaid')
            .reduce((s, a) => s + Math.max(0, (a.amount || 0) - (a.repaidAmount || 0)), 0),
        );
        const maxDeductible = round2(Math.max(0, baseSalary + commission - socialInsurance - deductions));
        const advanceDeduction = round2(Math.min(openAdvance, maxDeductible));
        const netSalary = round2(Math.max(0, baseSalary + commission - socialInsurance - deductions - advanceDeduction));

        const record: PayrollRecord = {
          id: generateId('pay'), employeeId: emp.id, employeeName: (isRTL ? emp.nameAr : emp.name) || emp.name || emp.nameAr,
          month: monthNames[selectedMonth], year: selectedYear,
          baseSalary, commission, bonus: 0, deductions, advanceDeduction, socialInsurance, netSalary,
          status: 'draft', createdAt: new Date().toISOString(),
        };
        if (!tryCommit({ type: 'ADD_PAYROLL', payload: record })) return;
        generated.push(record.employeeName);
      }
    }
    const period = `${t(`common.${monthNames[selectedMonth]}`)} ${selectedYear}`;
    if (!generated.length) {
      toast.info(isRTL ? `لا توجد رواتب جديدة لإنشائها لشهر ${period}` : `No new payroll drafts for ${period}`);
    } else if (generated.length === 1) {
      toast.success(isRTL ? `تم إنشاء مسودة راتب ${generated[0]} لشهر ${period}` : `Payroll draft created for ${generated[0]} for ${period}`);
    } else {
      toast.success(isRTL ? `تم إنشاء مسودات رواتب لشهر ${period} لعدد ${generated.length} من الموظفين` : `Created ${generated.length} payroll drafts for ${period}`);
    }
  };

  const handleUpdatePayrollField = (pay: PayrollRecord, patch: Partial<Pick<PayrollRecord, 'bonus' | 'advanceDeduction'>>) => {
    if (pay.status !== 'draft') return;
    const bonus = round2(Math.max(0, patch.bonus ?? pay.bonus ?? 0));
    const advanceDeduction = round2(Math.max(0, patch.advanceDeduction ?? pay.advanceDeduction ?? 0));
    const netSalary = round2(Math.max(0, pay.baseSalary + pay.commission + bonus - pay.deductions - pay.socialInsurance - advanceDeduction));
    dispatch({ type: 'UPDATE_PAYROLL', payload: { ...pay, bonus, advanceDeduction, netSalary } });
  };

  const handleApprovePayroll = (id: string) => {
    dispatch({ type: 'UPDATE_PAYROLL', payload: { ...payrollRecords.find(p => p.id === id)!, status: 'approved' } });
  };

  const handlePayPayroll = (pay: PayrollRecord) => {
    if (!canTriggerPayrollPay(can('hr', 'edit'), pay.status, payingPayrollRef.current, pay.id)) return;
    payingPayrollRef.current.add(pay.id);
    setPayingPayrollIds(new Set(payingPayrollRef.current));
    try {
      const safe = getActiveUnlockedSafe();
      if (!safe) {
        toast.error(isRTL ? 'الخزينة النشطة غير متاحة أو مغلقة لإغلاق الوردية.' : 'Active safe is unavailable or locked for a closed shift.');
        return;
      }
      if (safe.balance < pay.netSalary) {
        toast.error(
          isRTL
            ? `رصيد الخزينة (${formatCurrency(safe.balance)}) غير كافٍ لصرف راتب ${pay.employeeName} (${formatCurrency(pay.netSalary)}).`
            : `Insufficient safe balance (${formatCurrency(safe.balance)}) to pay ${pay.employeeName} (${formatCurrency(pay.netSalary)}).`,
        );
        return;
      }
      const safeLabel = isRTL ? safe.nameAr : safe.name;
      const confirmed = window.confirm(
        isRTL
          ? `صرف راتب ${pay.employeeName} بمبلغ ${formatCurrency(pay.netSalary)} من ${safeLabel}؟`
          : `Pay salary for ${pay.employeeName} of ${formatCurrency(pay.netSalary)} from ${safeLabel}?`,
      );
      if (!confirmed) return;
      if (!dispatch({ type: 'UPDATE_PAYROLL', payload: { ...pay, status: 'paid' } })) return;
      toast.success(isRTL ? `تم صرف راتب ${pay.employeeName} (${formatCurrency(pay.netSalary)}).` : `Paid ${pay.employeeName} (${formatCurrency(pay.netSalary)}).`);
    } finally {
      payingPayrollRef.current.delete(pay.id);
      setPayingPayrollIds(new Set(payingPayrollRef.current));
    }
  };

  const monthPayroll = payrollRecords.filter(p => p.month === monthNames[selectedMonth] && p.year === selectedYear);
  const unpaidPayrollTotal = round2(monthPayroll.filter(p => p.status !== 'paid').reduce((s, p) => s + p.netSalary, 0));
  const inputClassName =
    'w-full px-3 py-2 border border-border rounded-lg text-sm bg-card text-foreground placeholder:text-muted-foreground focus:outline-none focus:ring-2 focus:ring-primary/30';

  const openNewEmployeeModal = () => {
    setEditingEmployee(null);
    setEmployeeForm({
      employeeNumber: '',
      name: '',
      nameAr: '',
      phone: '',
      email: '',
      address: '',
      jobTitle: '',
      department: '',
      hireDate: '',
      salary: 0,
      commissionRate: 0,
      isActive: true,
    });
    setNewUserPassword('');
    setShowEmployeeModal(true);
  };

  return (
    <div className="space-y-6">
      <PageHeader
        title={t('nav.hr')}
        subtitle={
          isRTL
            ? 'إدارة شؤون الموظفين، الحضور والانصراف، كشوف الرواتب، والسلف'
            : 'Manage staff directory, daily attendance, payroll runs, and employee advances'
        }
        actions={
          <div className="flex flex-wrap items-center gap-2">
            {view === 'employees' && can('hr', 'create') && (
              <Button size="sm" onClick={openNewEmployeeModal} className="gap-1.5">
                <Plus size={16} />
                <span>{t('hr.newEmployee')}</span>
              </Button>
            )}
            {view === 'advances' && can('hr', 'create') && (
              <Button size="sm" onClick={openAddAdvance} className="gap-1.5">
                <Plus size={16} />
                <span>{t('hr.newAdvance')}</span>
              </Button>
            )}
          </div>
        }
      />

      {/* Summary */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <StatCard
          title={t('hr.employees')}
          value={<bdi dir="ltr" className="bidi-isolate font-mono">{employees.length}</bdi>}
          icon={<Users size={18} />}
          iconTone="primary"
        />
        <StatCard
          title={t('hr.present')}
          value={
            <bdi dir="ltr" className="bidi-isolate font-mono text-emerald-600 dark:text-emerald-400">
              {todayAttendance.filter(a => a.status === 'present' || a.status === 'late').length}
            </bdi>
          }
          icon={<CheckCircle size={18} />}
          iconTone="success"
        />
        <StatCard
          title={`${t('hr.payroll')} ${t('common.total')}`}
          value={
            <bdi dir="ltr" className="bidi-isolate font-mono text-primary">
              {formatCurrency(round2(monthPayroll.reduce((s, p) => s + p.netSalary, 0)))}
            </bdi>
          }
          icon={<DollarSign size={18} />}
          iconTone="primary"
        />
        <StatCard
          title={t('hr.outstanding')}
          value={
            <bdi dir="ltr" className="bidi-isolate font-mono text-amber-600 dark:text-amber-400">
              {formatCurrency(unpaidPayrollTotal)}
            </bdi>
          }
          icon={<DollarSign size={18} />}
          iconTone={unpaidPayrollTotal > 0 ? 'warning' : 'success'}
          meta={
            outstandingAdvances > 0 ? (
              <span className="font-mono">
                {t('hr.advances')}: <bdi dir="ltr" className="bidi-isolate">{formatCurrency(outstandingAdvances)}</bdi>
              </span>
            ) : undefined
          }
        />
      </div>

      {/* Tabs + Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="bg-surface-container-low rounded-xl border border-border/70 p-1 inline-flex flex-wrap gap-1">
          {(['employees', 'attendance', 'payroll', 'advances'] as const).map(v => (
            <button
              key={v}
              type="button"
              onClick={() => setView(v)}
              className={`px-4 py-1.5 rounded-lg text-sm font-medium transition-colors ${
                view === v
                  ? 'bg-primary text-primary-foreground shadow-sm'
                  : 'text-muted-foreground hover:text-foreground hover:bg-card'
              }`}
            >
              {t(`hr.${v}`)}
            </button>
          ))}
        </div>
        {view === 'employees' && (
          <div className="flex flex-wrap items-center gap-2 ms-auto">
            <div className="relative">
              <Search className="absolute start-3 top-1/2 -translate-y-1/2 w-4 h-4 text-muted-foreground pointer-events-none" />
              <input
                type="text"
                value={searchQuery}
                onChange={e => {
                  setSearchQuery(e.target.value);
                  setCurrentPage(1);
                }}
                placeholder={t('common.search')}
                className={`${inputClassName} ps-9 w-56`}
              />
            </div>
          </div>
        )}
        {view === 'attendance' && (
          <div className="flex gap-2 items-center ms-auto">
            <Calendar size={16} className="text-muted-foreground" />
            <input
              type="date"
              max={toLocalDateKey()}
              value={selectedDate}
              onChange={e => setSelectedDate(e.target.value)}
              className="px-3 py-2 border border-border rounded-lg text-sm bg-card text-foreground font-mono focus:outline-none focus:ring-2 focus:ring-primary/30"
            />
          </div>
        )}
        {view === 'payroll' && (
          <div className="flex flex-wrap gap-2 items-center ms-auto">
            <select value={selectedMonth} onChange={e => setSelectedMonth(Number(e.target.value))} className="px-3 py-2 border border-border rounded-lg text-sm bg-card text-foreground">
              {monthNames.map((m, i) => <option key={i} value={i}>{t(`common.${m}`)}</option>)}
            </select>
            <select value={selectedYear} onChange={e => setSelectedYear(Number(e.target.value))} className="px-3 py-2 border border-border rounded-lg text-sm bg-card text-foreground font-mono">
              {Array.from({ length: 5 }, (_, i) => new Date().getFullYear() - 2 + i).map(y => <option key={y} value={y}>{y}</option>)}
            </select>
            {can('hr', 'create') && (
              <Button size="sm" onClick={handleGeneratePayroll} className="gap-1.5">
                <Plus size={15} />
                <span>{t('common.add')}</span>
              </Button>
            )}
          </div>
        )}
      </div>

      {/* Employees View */}
      {view === 'employees' && (
        <div className="bg-card rounded-xl border border-border overflow-hidden">
          {paginatedEmployees.length === 0 ? (
            <StateFeedback
              state={searchQuery.trim() ? 'no-results' : 'empty'}
              title={searchQuery.trim() ? (isRTL ? 'لا يوجد موظفون مطابقون' : 'No matching employees') : t('common.noData')}
              actionLabel={
                searchQuery.trim()
                  ? isRTL
                    ? 'مسح البحث'
                    : 'Clear search'
                  : can('hr', 'create')
                    ? t('hr.newEmployee')
                    : undefined
              }
              onAction={
                searchQuery.trim()
                  ? () => setSearchQuery('')
                  : can('hr', 'create')
                    ? openNewEmployeeModal
                    : undefined
              }
            />
          ) : (
            <>
              <div className="overflow-x-auto">
                <table className="w-full text-sm">
                  <thead>
                    <tr className="bg-surface-container-low border-b border-border">
                      <th className="px-4 py-3 text-xs font-semibold text-muted-foreground uppercase text-start">{t('hr.employeeNumber')}</th>
                      <th className="px-4 py-3 text-xs font-semibold text-muted-foreground uppercase text-start">{t('hr.employeeName')}</th>
                      <th className="px-4 py-3 text-xs font-semibold text-muted-foreground uppercase text-start">{t('hr.jobTitle')}</th>
                      <th className="px-4 py-3 text-xs font-semibold text-muted-foreground uppercase text-start">{t('hr.department')}</th>
                      <th className="px-4 py-3 text-xs font-semibold text-muted-foreground uppercase text-start">{t('hr.salary')}</th>
                      <th className="px-4 py-3 text-xs font-semibold text-muted-foreground uppercase text-start">{t('common.status')}</th>
                      <th className="px-4 py-3 text-xs font-semibold text-muted-foreground uppercase text-start">{t('hr.userAccount')}</th>
                      <th className="px-4 py-3 text-xs font-semibold text-muted-foreground uppercase text-end">{t('common.actions')}</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-border">
                    {paginatedEmployees.map(emp => (
                      <tr key={emp.id} className="hover:bg-surface-container-low transition-colors">
                        <td className="px-4 py-3">
                          <CodeToken className="text-primary">{emp.employeeNumber}</CodeToken>
                        </td>
                        <td className="px-4 py-3">
                          <p className="font-medium text-foreground">{isRTL ? emp.nameAr : emp.name}</p>
                          {emp.phone && (
                            <p className="text-xs font-mono text-muted-foreground">
                              <bdi dir="ltr" className="bidi-isolate">{emp.phone}</bdi>
                            </p>
                          )}
                        </td>
                        <td className="px-4 py-3 text-muted-foreground">{emp.jobTitle}</td>
                        <td className="px-4 py-3 text-muted-foreground">{emp.department}</td>
                        <td className="px-4 py-3 font-mono font-medium"><bdi dir="ltr" className="bidi-isolate">{formatCurrency(emp.salary)}</bdi></td>
                        <td className="px-4 py-3">
                          <StatusBadge
                            tone={emp.isActive ? 'success' : 'error'}
                            label={emp.isActive ? t('common.active') : t('common.inactive')}
                          />
                        </td>
                        <td className="px-4 py-3">
                          {linkedUser(emp.userId) ? (
                            <div className="flex flex-col gap-1 items-start">
                              <span className="text-xs font-medium text-foreground">{linkedUser(emp.userId)!.name}</span>
                              <StatusBadge
                                tone={linkedUser(emp.userId)!.isActive ? 'pending' : 'neutral'}
                                label={roleLabel(linkedUser(emp.userId)!.role)}
                              />
                            </div>
                          ) : (
                            <span className="text-xs text-muted-foreground">{t('hr.noAccount')}</span>
                          )}
                        </td>
                        <td className="px-4 py-3">
                          <div className="flex items-center justify-end gap-1">
                            {can('hr', 'edit') && (
                              <Button
                                variant="ghost"
                                size="icon"
                                className="h-8 w-8 text-primary hover:bg-primary/10"
                                onClick={() => {
                                  setEditingEmployee(emp);
                                  setEmployeeForm({ ...emp });
                                  setShowEmployeeModal(true);
                                }}
                                title={t('common.edit')}
                                aria-label={t('common.edit')}
                              >
                                <Edit2 size={14} />
                              </Button>
                            )}
                            {can('hr', 'delete') && (
                              <Button
                                variant="ghost"
                                size="icon"
                                className="h-8 w-8 text-destructive hover:bg-destructive/10"
                                title={t('common.delete')}
                                aria-label={t('common.delete')}
                                onClick={() => {
                                  if (hasEmployeeReferences(state.data, emp.id)) {
                                    toast.warning(isRTL ? 'لا يمكن حذف موظف له حضور أو رواتب أو سلف. عطّله بدلًا من ذلك.' : 'This employee has attendance, payroll, or advances. Deactivate them instead.');
                                    return;
                                  }
                                  if (!confirm(t('notifications.confirmDelete'))) return;
                                  if (emp.userId && !dispatch({ type: 'UPDATE_EMPLOYEE', payload: { ...emp, userId: undefined } as Employee })) return;
                                  dispatch({ type: 'DELETE_EMPLOYEE', payload: emp.id });
                                }}
                              >
                                <Trash2 size={14} />
                              </Button>
                            )}
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              {totalPages > 1 && (
                <div className="px-4 py-3 border-t border-border flex items-center justify-center gap-2">
                  <Button
                    variant="outline"
                    size="icon"
                    className="h-8 w-8"
                    onClick={() => setCurrentPage(p => Math.max(1, p - 1))}
                    disabled={currentPage === 1}
                    aria-label={isRTL ? 'الصفحة السابقة' : 'Previous page'}
                  >
                    {isRTL ? <ChevronRight size={16} /> : <ChevronLeft size={16} />}
                  </Button>
                  <span className="text-xs font-mono text-muted-foreground px-2">
                    <bdi dir="ltr" className="bidi-isolate">{currentPage} / {totalPages}</bdi>
                  </span>
                  <Button
                    variant="outline"
                    size="icon"
                    className="h-8 w-8"
                    onClick={() => setCurrentPage(p => Math.min(totalPages, p + 1))}
                    disabled={currentPage === totalPages}
                    aria-label={isRTL ? 'الصفحة التالية' : 'Next page'}
                  >
                    {isRTL ? <ChevronLeft size={16} /> : <ChevronRight size={16} />}
                  </Button>
                </div>
              )}
            </>
          )}
        </div>
      )}

      {/* Attendance View */}
      {view === 'attendance' && (
        <div className="bg-card rounded-xl border border-border overflow-hidden">
          {employees.filter(e => e.isActive).length === 0 ? (
            <StateFeedback state="empty" title={t('common.noData')} />
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="bg-surface-container-low border-b border-border">
                    <th className="px-4 py-3 text-xs font-semibold text-muted-foreground uppercase text-start">{t('hr.employeeName')}</th>
                    <th className="px-4 py-3 text-xs font-semibold text-muted-foreground uppercase text-start">{t('hr.department')}</th>
                    <th className="px-4 py-3 text-xs font-semibold text-muted-foreground uppercase text-start">{t('hr.checkIn')}</th>
                    <th className="px-4 py-3 text-xs font-semibold text-muted-foreground uppercase text-start">{t('hr.checkOut')}</th>
                    <th className="px-4 py-3 text-xs font-semibold text-muted-foreground uppercase text-start">{t('hr.status')}</th>
                    <th className="px-4 py-3 text-xs font-semibold text-muted-foreground uppercase text-end">{t('common.actions')}</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border">
                  {employees.filter(e => e.isActive).map(emp => {
                    const record = todayAttendance.find(a => a.employeeId === emp.id);
                    return (
                      <tr key={emp.id} className="hover:bg-surface-container-low transition-colors">
                        <td className="px-4 py-3 font-medium text-foreground">{isRTL ? emp.nameAr : emp.name}</td>
                        <td className="px-4 py-3 text-muted-foreground">{emp.department}</td>
                        <td className="px-4 py-3 font-mono"><bdi dir="ltr" className="bidi-isolate">{record?.checkIn || '-'}</bdi></td>
                        <td className="px-4 py-3 font-mono"><bdi dir="ltr" className="bidi-isolate">{record?.checkOut || '-'}</bdi></td>
                        <td className="px-4 py-3">
                          <div className="flex items-center gap-1.5">
                            {getStatusIcon(record?.status || 'unrecorded')}
                            <span className="text-xs">{record ? t(`hr.fields.${record.status}`) : (isRTL ? 'غير مسجل' : 'Unrecorded')}</span>
                          </div>
                        </td>
                        <td className="px-4 py-3">
                          <div className="flex items-center justify-end gap-1">
                            {!record?.checkIn && (can('hr', 'create') || can('hr', 'edit')) && (
                              <Button
                                variant="ghost"
                                size="sm"
                                className="h-7 px-2 text-xs bg-emerald-500/12 text-emerald-700 dark:text-emerald-400 hover:bg-emerald-500/20"
                                onClick={() => handleCheckIn(emp.id)}
                              >
                                {t('hr.checkIn')}
                              </Button>
                            )}
                            {record?.checkIn && !record?.checkOut && (can('hr', 'create') || can('hr', 'edit')) && (
                              <Button
                                variant="ghost"
                                size="sm"
                                className="h-7 px-2 text-xs bg-amber-500/12 text-amber-700 dark:text-amber-400 hover:bg-amber-500/20"
                                onClick={() => handleCheckOut(emp.id)}
                              >
                                {t('hr.checkOut')}
                              </Button>
                            )}
                            {record && can('hr', 'edit') && (
                              <Button
                                variant="ghost"
                                size="icon"
                                className="h-8 w-8 text-primary hover:bg-primary/10"
                                onClick={() => setEditingAttendance({ ...record })}
                                title={t('common.edit')}
                                aria-label={t('common.edit')}
                              >
                                <Edit2 size={14} />
                              </Button>
                            )}
                            {record && can('hr', 'delete') && (
                              <Button
                                variant="ghost"
                                size="icon"
                                className="h-8 w-8 text-destructive hover:bg-destructive/10"
                                onClick={() => handleDeleteAttendance(record)}
                                title={t('common.delete')}
                                aria-label={t('common.delete')}
                              >
                                <Trash2 size={14} />
                              </Button>
                            )}
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {/* Payroll View */}
      {view === 'payroll' && (
        <div className="bg-card rounded-xl border border-border overflow-hidden">
          {monthPayroll.length === 0 ? (
            <StateFeedback
              state="empty"
              title={t('common.noData')}
              actionLabel={can('hr', 'create') ? t('common.add') : undefined}
              onAction={can('hr', 'create') ? handleGeneratePayroll : undefined}
            />
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="bg-surface-container-low border-b border-border">
                    <th className="px-4 py-3 text-xs font-semibold text-muted-foreground uppercase text-start">{t('hr.employeeName')}</th>
                    <th className="px-4 py-3 text-xs font-semibold text-muted-foreground uppercase text-start">{t('hr.baseSalary')}</th>
                    <th className="px-4 py-3 text-xs font-semibold text-muted-foreground uppercase text-start">{t('hr.commission')}</th>
                    <th className="px-4 py-3 text-xs font-semibold text-muted-foreground uppercase text-start">{isRTL ? 'المكافأة' : 'Bonus'}</th>
                    <th className="px-4 py-3 text-xs font-semibold text-muted-foreground uppercase text-start">{t('hr.deductions')}</th>
                    <th className="px-4 py-3 text-xs font-semibold text-muted-foreground uppercase text-start">{isRTL ? 'خصم سلف' : 'Advance Ded.'}</th>
                    <th className="px-4 py-3 text-xs font-semibold text-muted-foreground uppercase text-start">{t('hr.socialInsurance')}</th>
                    <th className="px-4 py-3 text-xs font-semibold text-muted-foreground uppercase text-start">{t('hr.netSalary')}</th>
                    <th className="px-4 py-3 text-xs font-semibold text-muted-foreground uppercase text-start">{t('common.status')}</th>
                    <th className="px-4 py-3 text-xs font-semibold text-muted-foreground uppercase text-end">{t('common.actions')}</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border">
                  {monthPayroll.map(pay => (
                    <tr key={pay.id} className="hover:bg-surface-container-low transition-colors">
                      <td className="px-4 py-3 font-medium text-foreground">{pay.employeeName}</td>
                      <td className="px-4 py-3 font-mono"><bdi dir="ltr" className="bidi-isolate">{formatCurrency(pay.baseSalary)}</bdi></td>
                      <td className="px-4 py-3 font-mono text-emerald-600 dark:text-emerald-400">
                        <bdi dir="ltr" className="bidi-isolate">+{formatCurrency(pay.commission)}</bdi>
                      </td>
                      <td className="px-4 py-3">
                        {pay.status !== 'draft' || !can('hr', 'edit') ? (
                          <bdi dir="ltr" className="bidi-isolate font-mono text-emerald-600 dark:text-emerald-400">
                            +{formatCurrency(pay.bonus || 0)}
                          </bdi>
                        ) : (
                          <input
                            type="number"
                            min={0}
                            step="0.01"
                            value={pay.bonus || 0}
                            onChange={e => handleUpdatePayrollField(pay, { bonus: Number(e.target.value) })}
                            className="w-20 px-2 py-1 border border-border rounded text-xs font-mono bg-card text-foreground"
                          />
                        )}
                      </td>
                      <td className="px-4 py-3 font-mono text-destructive">
                        <bdi dir="ltr" className="bidi-isolate">-{formatCurrency(pay.deductions)}</bdi>
                      </td>
                      <td className="px-4 py-3">
                        {pay.status !== 'draft' || !can('hr', 'edit') ? (
                          <bdi dir="ltr" className="bidi-isolate font-mono text-amber-600 dark:text-amber-400">
                            -{formatCurrency(pay.advanceDeduction || 0)}
                          </bdi>
                        ) : (
                          <input
                            type="number"
                            min={0}
                            step="0.01"
                            value={pay.advanceDeduction || 0}
                            onChange={e => handleUpdatePayrollField(pay, { advanceDeduction: Number(e.target.value) })}
                            className="w-20 px-2 py-1 border border-border rounded text-xs font-mono bg-card text-foreground"
                          />
                        )}
                      </td>
                      <td className="px-4 py-3 font-mono text-amber-600 dark:text-amber-400">
                        <bdi dir="ltr" className="bidi-isolate">-{formatCurrency(pay.socialInsurance)}</bdi>
                      </td>
                      <td className="px-4 py-3 font-mono font-bold text-primary">
                        <bdi dir="ltr" className="bidi-isolate">{formatCurrency(pay.netSalary)}</bdi>
                      </td>
                      <td className="px-4 py-3">
                        <StatusBadge
                          tone={pay.status === 'paid' ? 'success' : pay.status === 'approved' ? 'pending' : 'warning'}
                          label={t(`hr.${pay.status}`)}
                        />
                      </td>
                      <td className="px-4 py-3 text-end">
                        <div className="flex items-center justify-end gap-1">
                          {pay.status === 'draft' && can('hr', 'edit') && (
                            <Button size="sm" className="h-7 px-2.5 text-xs" onClick={() => handleApprovePayroll(pay.id)}>
                              {t('hr.approve')}
                            </Button>
                          )}
                          {pay.status === 'approved' && can('hr', 'edit') && (
                            <Button
                              size="sm"
                              disabled={payingPayrollIds.has(pay.id)}
                              onClick={() => handlePayPayroll(pay)}
                              className="h-7 px-2.5 text-xs bg-emerald-600 hover:bg-emerald-700 text-white"
                            >
                              {t('hr.pay')}
                            </Button>
                          )}
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {/* Advances View */}
      {view === 'advances' && (
        <div className="bg-card rounded-xl border border-border overflow-hidden">
          {employeeAdvances.length === 0 ? (
            <StateFeedback
              state="empty"
              title={t('common.noData')}
              actionLabel={can('hr', 'create') ? t('hr.newAdvance') : undefined}
              onAction={can('hr', 'create') ? openAddAdvance : undefined}
            />
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="bg-surface-container-low border-b border-border">
                    <th className="px-4 py-3 text-xs font-semibold text-muted-foreground uppercase text-start">{t('hr.employeeName')}</th>
                    <th className="px-4 py-3 text-xs font-semibold text-muted-foreground uppercase text-start">{t('hr.advanceDate')}</th>
                    <th className="px-4 py-3 text-xs font-semibold text-muted-foreground uppercase text-start">{t('hr.advanceAmount')}</th>
                    <th className="px-4 py-3 text-xs font-semibold text-muted-foreground uppercase text-start">{t('hr.repaid')}</th>
                    <th className="px-4 py-3 text-xs font-semibold text-muted-foreground uppercase text-start">{t('hr.remaining')}</th>
                    <th className="px-4 py-3 text-xs font-semibold text-muted-foreground uppercase text-start">{t('common.status')}</th>
                    <th className="px-4 py-3 text-xs font-semibold text-muted-foreground uppercase text-end">{t('common.actions')}</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border">
                  {employeeAdvances.map(adv => {
                    const remaining = adv.amount - (adv.repaidAmount || 0);
                    return (
                      <tr key={adv.id} className="hover:bg-surface-container-low transition-colors">
                        <td className="px-4 py-3 font-medium text-foreground">
                          {isRTL ? employees.find(e => e.id === adv.employeeId)?.nameAr || adv.employeeName : adv.employeeName}
                        </td>
                        <td className="px-4 py-3 font-mono text-xs text-muted-foreground">
                          <bdi dir="ltr" className="bidi-isolate">{adv.date}</bdi>
                        </td>
                        <td className="px-4 py-3 font-mono font-medium"><bdi dir="ltr" className="bidi-isolate">{formatCurrency(adv.amount)}</bdi></td>
                        <td className="px-4 py-3 font-mono text-emerald-600 dark:text-emerald-400">
                          <bdi dir="ltr" className="bidi-isolate">{formatCurrency(adv.repaidAmount || 0)}</bdi>
                        </td>
                        <td className="px-4 py-3 font-mono text-amber-600 dark:text-amber-400">
                          <bdi dir="ltr" className="bidi-isolate">{formatCurrency(remaining)}</bdi>
                        </td>
                        <td className="px-4 py-3">
                          <StatusBadge
                            tone={adv.status === 'repaid' ? 'success' : adv.status === 'partial' ? 'warning' : 'error'}
                            label={adv.status === 'repaid' ? t('hr.advRepaid') : adv.status === 'partial' ? t('hr.advPartial') : t('hr.advPending')}
                          />
                        </td>
                        <td className="px-4 py-3">
                          <div className="flex items-center justify-end gap-1">
                            {adv.status !== 'repaid' && can('hr', 'edit') && (
                              <Button
                                variant="ghost"
                                size="sm"
                                disabled={repayingAdvanceIds.has(adv.id)}
                                onClick={() => handleRepayAdvance(adv)}
                                className="h-7 px-2 text-xs bg-emerald-500/12 text-emerald-700 dark:text-emerald-400 hover:bg-emerald-500/20"
                              >
                                {t('hr.repay')}
                              </Button>
                            )}
                            {can('hr', 'edit') && (
                              <Button
                                variant="ghost"
                                size="icon"
                                className="h-8 w-8 text-primary hover:bg-primary/10"
                                aria-label={isRTL ? 'تعديل السلفة' : 'Edit advance'}
                                onClick={() => openEditAdvance(adv)}
                              >
                                <Edit2 size={14} />
                              </Button>
                            )}
                            {can('hr', 'delete') && (
                              <Button
                                variant="ghost"
                                size="icon"
                                className="h-8 w-8 text-destructive hover:bg-destructive/10"
                                aria-label={isRTL ? 'حذف السلفة' : 'Delete advance'}
                                onClick={() => handleDeleteAdvance(adv.id)}
                              >
                                <Trash2 size={14} />
                              </Button>
                            )}
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {/* Attendance Edit Modal */}
      {editingAttendance && (
        <ModalShell
          open
          onClose={() => setEditingAttendance(null)}
          size="md"
          title={isRTL ? 'تعديل سجل الحضور' : 'Edit Attendance Record'}
          icon={<Clock size={18} className="text-primary" />}
          footer={
            <div className="flex justify-end gap-2">
              <Button variant="outline" onClick={() => setEditingAttendance(null)}>
                {t('common.cancel')}
              </Button>
              <Button onClick={handleSaveAttendanceEdit}>
                {t('common.save')}
              </Button>
            </div>
          }
        >
          <div className="space-y-3">
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block text-xs text-muted-foreground mb-1">{t('hr.checkIn')}</label>
                <input type="time" value={editingAttendance.checkIn} onChange={e => setEditingAttendance({ ...editingAttendance, checkIn: e.target.value })} className={`${inputClassName} font-mono`} />
              </div>
              <div>
                <label className="block text-xs text-muted-foreground mb-1">{t('hr.checkOut')}</label>
                <input type="time" value={editingAttendance.checkOut} onChange={e => setEditingAttendance({ ...editingAttendance, checkOut: e.target.value })} className={`${inputClassName} font-mono`} />
              </div>
            </div>
            <div>
              <label className="block text-xs text-muted-foreground mb-1">{t('hr.status')}</label>
              <select value={editingAttendance.status} onChange={e => setEditingAttendance({ ...editingAttendance, status: e.target.value as AttendanceRecord['status'] })} className={inputClassName}>
                <option value="present">{t('hr.fields.present')}</option>
                <option value="late">{t('hr.fields.late')}</option>
                <option value="absent">{t('hr.fields.absent')}</option>
                <option value="leave">{isRTL ? 'إجازة / مستأذن' : 'Leave / Excused'}</option>
              </select>
            </div>
            <div>
              <label className="block text-xs text-muted-foreground mb-1">{t('common.notes')}</label>
              <input value={editingAttendance.notes} onChange={e => setEditingAttendance({ ...editingAttendance, notes: e.target.value })} className={inputClassName} />
            </div>
          </div>
        </ModalShell>
      )}

      {/* Advance Modal */}
      {showAdvanceModal && (
        <ModalShell
          open
          onClose={() => setShowAdvanceModal(false)}
          size="lg"
          title={editingAdvance ? t('common.edit') : t('hr.newAdvance')}
          icon={<DollarSign size={18} className="text-primary" />}
          footer={
            <div className="flex justify-end gap-2">
              <Button variant="outline" onClick={() => setShowAdvanceModal(false)}>
                {t('common.cancel')}
              </Button>
              <Button onClick={handleSaveAdvance}>
                {t('common.save')}
              </Button>
            </div>
          }
        >
          <div className="space-y-3">
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block text-xs text-muted-foreground mb-1">{t('hr.employeeName')}</label>
                <select value={advanceForm.employeeId} onChange={e => setAdvanceForm({ ...advanceForm, employeeId: e.target.value })} className={inputClassName}>
                  <option value="">{t('common.select')}</option>
                  {employees.map(e => <option key={e.id} value={e.id}>{isRTL ? e.nameAr : e.name}</option>)}
                </select>
              </div>
              <div>
                <label className="block text-xs text-muted-foreground mb-1">{t('hr.advanceDate')}</label>
                <input type="date" value={advanceForm.date} onChange={e => setAdvanceForm({ ...advanceForm, date: e.target.value })} className={`${inputClassName} font-mono`} />
              </div>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block text-xs text-muted-foreground mb-1">{t('hr.advanceAmount')}</label>
                <input type="number" value={advanceForm.amount} onChange={e => setAdvanceForm({ ...advanceForm, amount: Number(e.target.value) })} className={`${inputClassName} font-mono`} />
              </div>
              <div>
                <label className="block text-xs text-muted-foreground mb-1">{t('hr.repaid')}</label>
                <input type="number" value={advanceForm.repaidAmount} onChange={e => setAdvanceForm({ ...advanceForm, repaidAmount: Number(e.target.value) })} className={`${inputClassName} font-mono`} />
              </div>
            </div>
            <div>
              <label className="block text-xs text-muted-foreground mb-1">{t('hr.reason')}</label>
              <input value={advanceForm.reason} onChange={e => setAdvanceForm({ ...advanceForm, reason: e.target.value })} className={inputClassName} />
            </div>
            <div>
              <label className="block text-xs text-muted-foreground mb-1">{t('common.notes')}</label>
              <input value={advanceForm.notes} onChange={e => setAdvanceForm({ ...advanceForm, notes: e.target.value })} className={inputClassName} />
            </div>
          </div>
        </ModalShell>
      )}

      {/* Employee Modal */}
      {showEmployeeModal && (
        <ModalShell
          open
          onClose={() => setShowEmployeeModal(false)}
          size="lg"
          title={editingEmployee ? t('common.edit') : t('hr.newEmployee')}
          icon={<Users size={18} className="text-primary" />}
          footer={
            <div className="flex justify-end gap-2">
              <Button variant="outline" onClick={() => setShowEmployeeModal(false)}>
                {t('common.cancel')}
              </Button>
              <Button onClick={handleSaveEmployee}>
                {t('common.save')}
              </Button>
            </div>
          }
        >
          <div className="space-y-3">
            <div className="grid grid-cols-2 gap-3">
              <div><label className="block text-xs text-muted-foreground mb-1">{t('hr.employeeNumber')}</label><input value={employeeForm.employeeNumber} onChange={e => setEmployeeForm({ ...employeeForm, employeeNumber: e.target.value })} className={`${inputClassName} font-mono`} /></div>
              <div><label className="block text-xs text-muted-foreground mb-1">{t('hr.hireDate')}</label><input type="date" value={employeeForm.hireDate} onChange={e => setEmployeeForm({ ...employeeForm, hireDate: e.target.value })} className={`${inputClassName} font-mono`} /></div>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div><label className="block text-xs text-muted-foreground mb-1">{t('common.name')} EN</label><input value={employeeForm.name} onChange={e => setEmployeeForm({ ...employeeForm, name: e.target.value })} className={inputClassName} /></div>
              <div><label className="block text-xs text-muted-foreground mb-1">{t('common.name')} AR</label><input value={employeeForm.nameAr} onChange={e => setEmployeeForm({ ...employeeForm, nameAr: e.target.value })} className={inputClassName} /></div>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div><label className="block text-xs text-muted-foreground mb-1">{t('common.phone')}</label><input value={employeeForm.phone} onChange={e => setEmployeeForm({ ...employeeForm, phone: e.target.value })} className={`${inputClassName} font-mono`} /></div>
              <div><label className="block text-xs text-muted-foreground mb-1">{t('common.email')}</label><input value={employeeForm.email} onChange={e => setEmployeeForm({ ...employeeForm, email: e.target.value })} className={inputClassName} /></div>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div><label className="block text-xs text-muted-foreground mb-1">{t('hr.jobTitle')}</label><input value={employeeForm.jobTitle} onChange={e => setEmployeeForm({ ...employeeForm, jobTitle: e.target.value })} className={inputClassName} /></div>
              <div><label className="block text-xs text-muted-foreground mb-1">{t('hr.department')}</label><input value={employeeForm.department} onChange={e => setEmployeeForm({ ...employeeForm, department: e.target.value })} className={inputClassName} /></div>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div><label className="block text-xs text-muted-foreground mb-1">{t('hr.salary')}</label><input type="number" value={employeeForm.salary} onChange={e => setEmployeeForm({ ...employeeForm, salary: Number(e.target.value) })} className={`${inputClassName} font-mono`} /></div>
              <div><label className="block text-xs text-muted-foreground mb-1">{t('hr.commission')} %</label><input type="number" value={employeeForm.commissionRate} onChange={e => setEmployeeForm({ ...employeeForm, commissionRate: Number(e.target.value) })} className={`${inputClassName} font-mono`} /></div>
            </div>

            <div className="rounded-xl border border-border p-3.5 bg-surface-container-low space-y-3">
              <div className="flex items-center gap-2">
                <Link2 size={16} className="text-primary" />
                <p className="text-sm font-medium text-foreground">{t('hr.linkAccount')}</p>
              </div>
              <p className="text-xs text-muted-foreground">{t('hr.linkHint')}</p>

              {linkedUser(employeeForm.userId) ? (
                <div className="flex items-center justify-between gap-2">
                  <div className="flex flex-col">
                    <span className="text-sm font-medium text-foreground">{linkedUser(employeeForm.userId)!.name}</span>
                    <span className="text-xs text-muted-foreground">{linkedUser(employeeForm.userId)!.email}</span>
                  </div>
                  <div className="flex items-center gap-2">
                    <StatusBadge
                      tone={linkedUser(employeeForm.userId)!.isActive ? 'pending' : 'neutral'}
                      label={roleLabel(linkedUser(employeeForm.userId)!.role)}
                    />
                    <Button
                      variant="ghost"
                      size="sm"
                      onClick={handleUnlinkUser}
                      className="h-7 px-2 text-xs bg-destructive/10 text-destructive hover:bg-destructive/20 gap-1"
                    >
                      <Unlink size={12} /> {t('hr.unlink')}
                    </Button>
                  </div>
                </div>
              ) : (
                <div className="space-y-3">
                  <div className="flex gap-2">
                    <select value={employeeForm.userId || ''} onChange={e => handleLinkUser(e.target.value)} className={`${inputClassName} flex-1`}>
                      <option value="">{t('hr.linkExisting')}</option>
                      {availableUsers.map(u => <option key={u.id} value={u.id}>{u.name} ({u.email})</option>)}
                    </select>
                  </div>
                  <div className="grid grid-cols-3 gap-2">
                    <input type="password" value={newUserPassword} onChange={e => setNewUserPassword(e.target.value)} placeholder={t('common.password')} className={inputClassName} />
                    <select value={newUserRole} onChange={e => setNewUserRole(e.target.value as UserRole)} className={inputClassName}>
                      {roles.filter(r => r.id !== 'owner').map(r => <option key={r.id} value={r.id}>{isRTL ? r.nameAr : r.name}</option>)}
                    </select>
                    <Button variant="secondary" onClick={handleCreateAndLinkUser} className="gap-1">
                      <UserPlus size={14} /> {t('hr.createAndLink')}
                    </Button>
                  </div>
                  <p className="flex items-center gap-1 text-xs text-muted-foreground"><KeyRound size={12} /> {t('settings.errWeakPassword')}</p>
                </div>
              )}
            </div>
          </div>
        </ModalShell>
      )}
    </div>
  );
}
