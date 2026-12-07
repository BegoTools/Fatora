import { saveFile } from '@/services/saveFile';
import { useState, useEffect } from 'react';
import { useTranslation } from 'react-i18next';
import { toast } from 'sonner';
import { Save, Upload, Download, RotateCcw, Building2, Globe, Database, Users, Shield, X, Plus, Trash2, Sparkles, Lock, Pencil, ReceiptText, Image as ImageIcon, Store, DollarSign, RefreshCw, GripVertical, Cloud, KeyRound } from 'lucide-react';
import { LicenseSettings } from '@/components/settings/LicenseSettings';
import { useApp } from '@/context/AppContext';
import { useAuth } from '@/context/AuthContext';
import { exportState, forceOverwriteTenantState, generateId, parseAndMigrateBackupState } from '@/db';
import { parseStrictNumber } from '@/lib/validation';
import { round2 } from '@/lib/money';
import { resetCompanyDatabaseAsync } from '@/services/databaseMaintenance';
import { restoreSignedBackup } from '@/db/backup';
import { getPlatformAdminStatus } from '@/services/ai/providers';
import { PlatformAdminAIPanel } from '@/components/settings/PlatformAdminAIPanel';
import * as authService from '@/services/auth';
import * as rolesService from '@/services/roles';
import type { User, UserRole, InvoiceDesign, InvoiceLayoutSettings, InvoiceSectionId, InvoiceCustomField, AuditLogEntry, Branch } from '@/types';
import type { RoleDefinition, RolePermissions, PermissionModule, PermissionAction } from '@/types/permissions';
import { PERMISSION_MODULES, PERMISSION_ACTIONS, emptyPermissions, normalizePermissions } from '@/types/permissions';
import { InvoiceSpreadsheetDesigner } from '@/components/invoice/InvoiceSpreadsheetDesigner';
import { resolveInvoiceSpreadsheetTemplate } from '@/components/invoice/invoiceSpreadsheetTemplate';
import { aiManager } from '@/services/ai';
import { SectorProfileModal } from '@/components/sectors/SectorProfileModal';
import { DatabaseMaintenanceModal } from '@/components/database/DatabaseMaintenanceModal';
import { CashAuditModal } from '@/components/cashAudit/CashAuditModal';
import { CloudSyncSettings } from '@/components/settings/CloudSyncSettings';

export function Settings() {
  const { t, i18n } = useTranslation();
  const isRTL = i18n.language === 'ar';
  const { state, dispatch, readOnly } = useApp();
  const { user: currentUser, roles, can, isOwner, reloadRoles } = useAuth();
  const { company, invoiceDesign, employees } = state.data;

  const canManageUsers = isOwner || can('users', 'view');
  const canEditUsers = isOwner || can('users', 'edit');
  const canEditSettings = isOwner || can('settings', 'edit');
  const canDesignInvoice = canEditSettings;

  const [tab, setTab] = useState<'company' | 'license' | 'invoice' | 'users' | 'roles' | 'backup' | 'language' | 'ai' | 'sync' | 'account'>('company');
  const [oldPassword, setOldPassword] = useState('');
  const [newAccountPassword, setNewAccountPassword] = useState('');
  const [confirmAccountPassword, setConfirmAccountPassword] = useState('');
  const [changingPassword, setChangingPassword] = useState(false);
  const [companyForm, setCompanyForm] = useState({ ...company });
  const [socialInsuranceInput, setSocialInsuranceInput] = useState(String(company.socialInsuranceRate ?? 8));
  const [vatRateInput, setVatRateInput] = useState(String(Math.round(((company.vatRate ?? 0.14) * 100) * 100) / 100));
  const [cashierMaxDiscountInput, setCashierMaxDiscountInput] = useState(String(company.cashierMaxDiscountPercent ?? 10));
  const [designForm, setDesignForm] = useState<InvoiceDesign>(invoiceDesign);
  const [draggedSection, setDraggedSection] = useState<InvoiceSectionId | null>(null);
  const [selectedSection, setSelectedSection] = useState<InvoiceSectionId>('header');
  const [users, setUsers] = useState<User[]>([]);
  const [showUserModal, setShowUserModal] = useState(false);
  const [userForm, setUserForm] = useState<Partial<User>>({ name: '', email: '', role: 'cashier', isActive: true });
  const [userPassword, setUserPassword] = useState('');
  const [userError, setUserError] = useState('');
  const [editingUser, setEditingUser] = useState<User | null>(null);
  const [importText, setImportText] = useState('');
  const [showImportModal, setShowImportModal] = useState(false);
  const [restoreConfirmed, setRestoreConfirmed] = useState(false);
  const [restoringBackup, setRestoringBackup] = useState(false);
  const [showSectorModal, setShowSectorModal] = useState(false);
  const [showDbMaintenanceModal, setShowDbMaintenanceModal] = useState(false);
  const [showCashAuditModal, setShowCashAuditModal] = useState(false);
  const [showResetToZeroModal, setShowResetToZeroModal] = useState(false);
  const [resettingToZero, setResettingToZero] = useState(false);
  const [preserveCompanyOnReset, setPreserveCompanyOnReset] = useState(true);
  const [branchNameEn, setBranchNameEn] = useState('');
  const [branchNameAr, setBranchNameAr] = useState('');
  const [editingBranch, setEditingBranch] = useState<Branch | null>(null);

  const [showRoleModal, setShowRoleModal] = useState(false);
  const [editingRole, setEditingRole] = useState<RoleDefinition | null>(null);
  const [roleForm, setRoleForm] = useState<{ name: string; nameAr: string; permissions: RolePermissions }>({
    name: '', nameAr: '', permissions: emptyPermissions(),
  });
  const [roleError, setRoleError] = useState('');
  const [suggesting, setSuggesting] = useState(false);

  const handleSuggestPermissions = async () => {
    if (!roleForm.name.trim()) { setRoleError(t('settings.errInvalidFields')); return; }
    setSuggesting(true);
    try {
      const suggested = await aiManager.suggestRolePermissions(roleForm.name, roleForm.nameAr);
      setRoleForm(prev => ({ ...prev, permissions: suggested }));
    } catch {
      setRoleError(t('settings.suggestFailed'));
    } finally {
      setSuggesting(false);
    }
  };

  const [savingUser, setSavingUser] = useState(false);

  const refreshUsers = async () => {
    const accounts = await authService.listAccounts();
    setUsers(accounts);
  };

  useEffect(() => {
    void refreshUsers();
  }, []);

  const [isPlatformAdmin, setIsPlatformAdmin] = useState(false);

  useEffect(() => {
    let active = true;
    void getPlatformAdminStatus().then((status) => {
      if (!active) return;
      setIsPlatformAdmin(status);
      if (!status && tab === 'ai') {
        setTab('company');
      }
    });
    return () => {
      active = false;
    };
  }, [currentUser?.id, tab]);

  const handleSaveCompany = () => {
    const socialRes = parseStrictNumber(socialInsuranceInput, { allowNegative: false, max: 100 });
    if (!socialRes.ok) {
      toast.error(isRTL ? 'نسبة التأمينات الاجتماعية يجب أن تكون رقمًا بين 0 و 100.' : 'Social insurance rate must be a number between 0 and 100.');
      return;
    }
    const vatRes = parseStrictNumber(vatRateInput, { allowNegative: false, max: 100 });
    if (!vatRes.ok) {
      toast.error(isRTL ? 'نسبة ضريبة القيمة المضافة يجب أن تكون رقمًا بين 0 و 100.' : 'Default VAT rate must be a number between 0 and 100.');
      return;
    }
    const maxDiscRes = parseStrictNumber(cashierMaxDiscountInput, { allowNegative: false, max: 100 });
    if (!maxDiscRes.ok) {
      toast.error(isRTL ? 'الحد الأقصى لخصم الكاشير يجب أن يكون رقمًا بين 0 و 100.' : 'Cashier max discount must be a number between 0 and 100.');
      return;
    }

    const nextCompany = {
      ...companyForm,
      socialInsuranceRate: round2(socialRes.value),
      vatRate: Math.round((vatRes.value / 100) * 10000) / 10000,
      cashierMaxDiscountPercent: round2(maxDiscRes.value),
    };

    const currentComparable = {
      ...company,
      socialInsuranceRate: company.socialInsuranceRate ?? 8,
      vatRate: company.vatRate ?? 0.14,
      cashierMaxDiscountPercent: company.cashierMaxDiscountPercent ?? 10,
    };
    const nextComparable = {
      ...nextCompany,
      socialInsuranceRate: nextCompany.socialInsuranceRate,
      vatRate: nextCompany.vatRate,
      cashierMaxDiscountPercent: nextCompany.cashierMaxDiscountPercent,
    };

    if (JSON.stringify(currentComparable) === JSON.stringify(nextComparable)) {
      toast.info(isRTL ? 'لا توجد تغييرات لحفظها.' : 'No changes to save.');
      return;
    }

    setCompanyForm(nextCompany);
    dispatch({ type: 'UPDATE_COMPANY', payload: nextCompany });
    toast.success(t('notifications.saved'));
  };

  const handleLogoUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    if (!file.type.startsWith('image/')) { toast.warning(t('settings.logoInvalid')); return; }
    if (file.size > 1024 * 1024) { toast.warning(t('settings.logoTooLarge')); return; }
    const reader = new FileReader();
    reader.onload = () => setDesignForm(prev => ({ ...prev, logo: String(reader.result) }));
    reader.readAsDataURL(file);
    e.target.value = '';
  };

  const setLabel = (key: keyof InvoiceDesign['labels'], value: string) => {
    setDesignForm(prev => ({ ...prev, labels: { ...prev.labels, [key]: value } }));
  };

  const handleSaveDesign = () => {
    dispatch({ type: 'UPDATE_INVOICE_DESIGN', payload: designForm });
    toast.success(t('notifications.saved'));
  };

  const invoiceLayout: InvoiceLayoutSettings = {
    sectionOrder: ['header', 'details', 'items', 'totals', 'footer'],
    fontFamily: 'Arial, sans-serif', baseFontSize: 13, headerHeight: 112, logoWidth: 150,
    tableFontSize: 13, showFooter: true, tableHeaderColor: '#000000', totalsLabelColor: '#434343',
    ...designForm.layout,
  };
  const updateInvoiceLayout = (patch: Partial<InvoiceLayoutSettings>) => {
    setDesignForm(previous => ({ ...previous, layout: { ...invoiceLayout, ...patch } }));
  };
  const updateSectionStyleFor = (section: InvoiceSectionId, patch: NonNullable<InvoiceLayoutSettings['sectionStyles']>[InvoiceSectionId]) => {
    setDesignForm(previous => ({
      ...previous,
      layout: {
        ...invoiceLayout,
        sectionStyles: {
          ...invoiceLayout.sectionStyles,
          [section]: { ...invoiceLayout.sectionStyles?.[section], ...patch },
        },
      },
    }));
  };
  const updateSectionStyle = (patch: NonNullable<InvoiceLayoutSettings['sectionStyles']>[InvoiceSectionId]) => updateSectionStyleFor(selectedSection, patch);
  const addCustomField = () => setDesignForm(previous => ({
    ...previous,
    customFields: [...(previous.customFields || []), { labelEn: 'New field', labelAr: 'حقل جديد', value: '' }],
  }));
  const updateCustomField = (index: number, patch: Partial<InvoiceCustomField>) => setDesignForm(previous => ({
    ...previous,
    customFields: (previous.customFields || []).map((field, i) => i === index ? { ...field, ...patch } : field),
  }));
  const removeCustomField = (index: number) => setDesignForm(previous => ({
    ...previous,
    customFields: (previous.customFields || []).filter((_, i) => i !== index),
  }));
  const sectionLabels: Record<InvoiceSectionId, string> = {
    header: isRTL ? 'رأس الفاتورة' : 'Invoice header',
    details: isRTL ? 'بيانات الفاتورة' : 'Invoice details',
    items: isRTL ? 'جدول الأصناف' : 'Items table',
    totals: isRTL ? 'الإجماليات' : 'Totals',
    footer: isRTL ? 'تذييل الفاتورة' : 'Invoice footer',
  };
  const moveSection = (target: InvoiceSectionId) => {
    if (!draggedSection || draggedSection === target) return;
    const order = [...invoiceLayout.sectionOrder];
    const from = order.indexOf(draggedSection);
    const to = order.indexOf(target);
    order.splice(from, 1);
    order.splice(to, 0, draggedSection);
    updateInvoiceLayout({ sectionOrder: order });
    setDraggedSection(null);
  };
  const handleResetToZero = () => {
    if (!isOwner) { toast.error(t('settings.errForbidden')); return; }
    if (readOnly) { toast.warning(isRTL ? 'التطبيق في وضع القراءة فقط.' : 'Application is in read-only mode.'); return; }
    setShowResetToZeroModal(true);
  };

  const confirmResetToZero = async () => {
    if (resettingToZero) return;
    if (!isOwner) { toast.error(t('settings.errForbidden')); return; }
    if (readOnly) { toast.warning(isRTL ? 'التطبيق في وضع القراءة فقط.' : 'Application is in read-only mode.'); return; }
    setResettingToZero(true);
    try {
      const res = await resetCompanyDatabaseAsync(
        state.data,
        { isOwner, readOnly, actorName: currentUser?.name || 'Owner' },
        { preserveCompanyProfile: preserveCompanyOnReset },
      );
      dispatch({ type: 'SET_STATE', payload: res.state });
      setCompanyForm({ ...res.state.company });
      setSocialInsuranceInput(String(res.state.company.socialInsuranceRate ?? 8));
      setVatRateInput(String(Math.round(((res.state.company.vatRate ?? 0.14) * 100) * 100) / 100));
      setCashierMaxDiscountInput(String(res.state.company.cashierMaxDiscountPercent ?? 10));
      setDesignForm(res.state.invoiceDesign);
      setShowResetToZeroModal(false);
      if (res.cloudSynced) {
        toast.success(
          isRTL
            ? 'تم تصفير كل بيانات الشركة محليًا وعلى قاعدة البيانات السحابية بنجاح.'
            : 'All company data was reset locally and in the cloud database.',
        );
      } else {
        toast.success(t('settings.resetToZeroDone'));
      }
    } catch (err) {
      toast.error(
        err instanceof Error
          ? err.message
          : (isRTL ? 'تعذر تصفير البيانات.' : 'Failed to reset data.'),
      );
    } finally {
      setResettingToZero(false);
    }
  };

  const handleExport = async () => {
    if (!canEditSettings) { toast.error(t('settings.errForbidden')); return; }
    const data = exportState();
    const fileName = `fatora_backup_${new Date().toISOString().split('T')[0]}.json`;
    const blob = new Blob([data], { type: 'application/json' });
    if (await saveFile(blob, fileName)) toast.success(t('settings.backupSuccess'));
  };

  const handleImportFile = (file: File | undefined) => {
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => setImportText(String(reader.result || ''));
    reader.onerror = () => toast.error(t('settings.importInvalid'));
    reader.readAsText(file);
  };

  const handleImport = async () => {
    if (!canEditSettings) { toast.error(t('settings.errForbidden')); return; }
    if (readOnly) { toast.warning(isRTL ? 'التطبيق في وضع القراءة فقط.' : 'Application is in read-only mode.'); return; }
    if (!restoreConfirmed) {
      toast.warning(isRTL ? 'يرجى تأكيد فهمك لاستبدال بيانات الشركة بالكامل.' : 'Please confirm you understand all company data will be replaced.');
      return;
    }
    if (restoringBackup) return;
    setRestoringBackup(true);
    try {
      let payload = importText;
      try {
        const parsed = JSON.parse(importText);
        // دعم ملفات .esbak الموقعة (غلاف يحتوي state) — تحقق من التوقيع ثم فك الغلاف
        if (parsed && typeof parsed === 'object' && (parsed.app === 'fatora-erp' || parsed.app === 'fatora' || parsed.app === 'easy-store-erp') && parsed.signature && parsed.state) {
          const restored = await restoreSignedBackup(importText);
          if (!restored.ok) { toast.error(restored.error); return; }
          payload = JSON.stringify(restored.state);
        }
      } catch {
        toast.error(t('settings.importInvalid'));
        return;
      }

      const migratedState = parseAndMigrateBackupState(payload);
      if (!migratedState) {
        toast.error(t('settings.importInvalid'));
        return;
      }

      const auditEntry: AuditLogEntry = {
        id: generateId('audit'),
        action: 'BACKUP_RESTORE',
        entityType: 'Company',
        entityId: migratedState.company?.name || 'company',
        description: `Restored backup (${migratedState.items.length} items, ${migratedState.salesInvoices.length} sales, ${migratedState.customers.length} customers)`,
        createdAt: new Date().toISOString(),
        createdBy: currentUser?.name || 'Owner',
      };
      migratedState.auditLogs = [...(migratedState.auditLogs || []), auditEntry];

      const forceRes = await forceOverwriteTenantState(migratedState);
      if (!forceRes.ok) {
        toast.error(forceRes.error || t('settings.importInvalid'));
        return;
      }
      toast.success(
        isRTL
          ? `تمت استعادة النسخة (${migratedState.items.length} صنف، ${migratedState.salesInvoices.length} فاتورة)${forceRes.cloudSynced ? ' ومزامنتها سحابيًا' : ''}.`
          : `Backup restored (${migratedState.items.length} items, ${migratedState.salesInvoices.length} invoices)${forceRes.cloudSynced ? ' and synced to cloud' : ''}.`,
      );
      setShowImportModal(false);
      setImportText('');
      setRestoreConfirmed(false);
      setTimeout(() => window.location.reload(), 300);
    } finally {
      setRestoringBackup(false);
    }
  };

  const roleLabel = (roleId: UserRole) => {
    const def = roles.find(r => r.id === roleId);
    if (def) return isRTL ? def.nameAr : def.name;
    return roleId;
  };
  const assignableRoles = roles.filter(r => r.id !== 'owner');
  const moduleLabel = (m: PermissionModule) => (m === 'users' ? t('settings.users') : t(`nav.${m}`));
  const actionLabel = (a: PermissionAction) => t(`permissions.${a}`);

  const openAddUser = () => {
    setEditingUser(null);
    setUserForm({ name: '', email: '', role: 'cashier', isActive: true });
    setUserPassword('');
    setUserError('');
    setShowUserModal(true);
  };

  const openEditUser = (u: User) => {
    setEditingUser(u);
    setUserForm({ ...u });
    setUserPassword('');
    setUserError('');
    setShowUserModal(true);
  };

  const handleSaveUser = async () => {
    if (savingUser) return;
    setUserError('');
    if (!userForm.name?.trim() || !userForm.email?.trim()) {
      setUserError(t('settings.errInvalidFields'));
      return;
    }
    const mapError = (error?: string) =>
      error === 'email_exists' ? t('settings.errEmailExists')
        : error === 'weak_password' ? t('settings.errWeakPassword')
          : error === 'owner_protected' ? t('settings.errOwnerProtected')
            : error === 'forbidden' ? t('settings.errForbidden')
              : t('settings.errInvalidFields');
    setSavingUser(true);
    try {
      if (editingUser) {
        const res = await authService.updateAccount(editingUser.id, {
          name: userForm.name.trim(),
          role: userForm.role as UserRole,
          isActive: userForm.isActive,
        });
        if (!res.ok) { setUserError(mapError(res.error)); return; }
        setUsers(prev => prev.map(u => u.id === editingUser.id
          ? { ...u, name: userForm.name!.trim(), role: (userForm.role as UserRole) || u.role, isActive: Boolean(userForm.isActive) }
          : u));
      } else {
        const res = await authService.adminCreateAccount(
          userForm.name.trim(), userForm.email.trim(), userPassword, userForm.role as UserRole,
        );
        if (!res.ok) { setUserError(mapError(res.error)); return; }
        if (res.user) {
          setUsers(prev => [...prev, res.user!]);
        }
      }
      setShowUserModal(false);
      setEditingUser(null);
      setUserForm({ name: '', email: '', role: 'cashier', isActive: true });
      setUserPassword('');
      toast.success(t('notifications.saved'));
      await refreshUsers();
    } catch (err) {
      setUserError(err instanceof Error ? err.message : t('settings.errInvalidFields'));
    } finally {
      setSavingUser(false);
    }
  };

  const handleDeleteUser = async (u: User) => {
    if (u.role === 'owner') { toast.warning(t('settings.cannotDeleteOwner')); return; }
    if (u.id === currentUser?.id) { toast.warning(t('settings.cannotDeleteSelf')); return; }
    if (window.confirm(t('notifications.confirmDelete'))) {
      const result = await authService.deleteAccount(u.id);
      if (!result.ok) {
        toast.error(result.error === 'forbidden' ? t('settings.errForbidden') : t('settings.errInvalidFields'));
        return;
      }
      // لا تترك رابطًا محليًا لحساب أزيل من الفريق؛ الحساب نفسه أُزيل أولًا بنجاح.
      employees
        .filter(employee => employee.userId === u.id)
        .forEach(employee => dispatch({ type: 'UPDATE_EMPLOYEE', payload: { ...employee, userId: undefined } }));
      refreshUsers();
    }
  };

  // ── إدارة الرتب ──────────────────────────────────────────
  const openAddRole = () => {
    setEditingRole(null);
    setRoleForm({ name: '', nameAr: '', permissions: emptyPermissions() });
    setRoleError('');
    setShowRoleModal(true);
  };

  const openEditRole = (r: RoleDefinition) => {
    setEditingRole(r);
    setRoleForm({ name: r.name, nameAr: r.nameAr, permissions: normalizePermissions(r.permissions) });
    setRoleError('');
    setShowRoleModal(true);
  };

  const toggleRolePerm = (module: PermissionModule, action: PermissionAction) => {
    setRoleForm(prev => {
      const next = { ...prev.permissions, [module]: { ...prev.permissions[module], [action]: !prev.permissions[module][action] } };
      // تفعيل "عرض" تلقائياً عند تفعيل أي إجراء آخر
      if (action !== 'view' && next[module][action]) next[module].view = true;
      return { ...prev, permissions: next };
    });
  };

  const handleSaveRole = async () => {
    setRoleError('');
    if (!roleForm.name.trim()) { setRoleError(t('settings.errInvalidFields')); return; }
    const res = editingRole
      ? await rolesService.updateRole(editingRole.id, { name: roleForm.name, nameAr: roleForm.nameAr, permissions: roleForm.permissions })
      : await rolesService.createRole(roleForm.name, roleForm.nameAr, roleForm.permissions);
    if (!res.ok) {
      setRoleError(res.error === 'exists' ? t('settings.errRoleExists')
        : res.error === 'protected' ? t('settings.errOwnerProtected')
          : t('settings.errInvalidFields'));
      return;
    }
    setShowRoleModal(false);
    setEditingRole(null);
    await reloadRoles();
  };

  const handleDeleteRole = async (r: RoleDefinition) => {
    if (r.isSystem) { toast.warning(t('settings.errRoleProtected')); return; }
    const inUse = users.some(u => u.role === r.id);
    if (inUse) { toast.warning(t('settings.errRoleInUse')); return; }
    if (window.confirm(t('notifications.confirmDelete'))) {
      await rolesService.deleteRole(r.id);
      await reloadRoles();
    }
  };

  const handleChangeAccountPassword = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!currentUser) return;
    if (newAccountPassword.length < 8) {
      toast.error(isRTL ? 'كلمة السر الجديدة يجب ألا تقل عن 8 أحرف.' : 'New password must be at least 8 characters.');
      return;
    }
    if (newAccountPassword !== confirmAccountPassword) {
      toast.error(isRTL ? 'كلمتا السر غير متطابقتين.' : 'Passwords do not match.');
      return;
    }
    setChangingPassword(true);
    try {
      const res = await authService.changePassword(currentUser.id, oldPassword, newAccountPassword);
      if (!res.ok) {
        toast.error(
          res.error === 'invalid_credentials'
            ? (isRTL ? 'كلمة السر الحالية غير صحيحة.' : 'Current password is incorrect.')
            : (res.error || (isRTL ? 'تعذّر تحديث كلمة السر.' : 'Could not update password.')),
        );
        return;
      }
      setOldPassword('');
      setNewAccountPassword('');
      setConfirmAccountPassword('');
      toast.success(isRTL ? 'تم تحديث كلمة السر بنجاح.' : 'Password updated successfully.');
    } finally {
      setChangingPassword(false);
    }
  };

  const tabs = [
    { id: 'company', label: t('settings.company'), icon: <Building2 size={16} /> },
    { id: 'license', label: isRTL ? 'الترخيص والتفعيل' : 'License & Activation', icon: <KeyRound size={16} /> },
    { id: 'account', label: isRTL ? 'أمان الحساب' : 'Account Security', icon: <Lock size={16} /> },
    ...(canDesignInvoice ? [{ id: 'invoice', label: t('settings.invoiceDesigner'), icon: <ReceiptText size={16} /> }] : []),
    ...(canManageUsers ? [{ id: 'users', label: t('settings.users'), icon: <Users size={16} /> }] : []),
    ...(canEditUsers ? [{ id: 'roles', label: t('settings.roles'), icon: <Shield size={16} /> }] : []),
    ...(isPlatformAdmin ? [{ id: 'ai', label: t('settings.ai'), icon: <Sparkles size={16} /> }] : []),
    { id: 'language', label: t('settings.language'), icon: <Globe size={16} /> },
    { id: 'backup', label: t('settings.backup'), icon: <Database size={16} /> },
    { id: 'sync', label: isRTL ? 'تخزين سحابي' : 'Cloud Sync', icon: <Cloud size={16} /> },
  ];

  return (
    <div className="space-y-4">
      {/* Tabs */}
      <div className={`bg-card rounded-xl border border-border p-1 inline-flex flex-wrap ${isRTL ? 'flex-row-reverse' : ''}`}>
        {tabs.map(t => (
          <button key={t.id} onClick={() => setTab(t.id as typeof tab)} className={`px-4 py-2 rounded-lg text-sm font-medium transition-colors flex items-center gap-1.5 ${tab === t.id ? 'bg-primary text-primary-foreground' : 'text-muted-foreground hover:bg-accent'}`}>
            {t.icon} {t.label}
          </button>
        ))}
      </div>

      {/* Company Settings */}
      {tab === 'company' && (
        <div className="bg-card rounded-xl border border-border p-6 max-w-2xl">
          <h3 className="text-lg font-semibold text-foreground mb-4">{t('settings.company')}</h3>
          <div className="space-y-4">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div><label className="block text-xs font-medium text-muted-foreground mb-1">{t('settings.companyName')} EN</label><input value={companyForm.name} onChange={e => setCompanyForm({ ...companyForm, name: e.target.value })} className="w-full px-3 py-2 border border-border rounded-lg text-sm focus:ring-2 focus:ring-primary" /></div>
              <div><label className="block text-xs font-medium text-muted-foreground mb-1">{t('settings.companyName')} AR</label><input value={companyForm.nameAr} onChange={e => setCompanyForm({ ...companyForm, nameAr: e.target.value })} className="w-full px-3 py-2 border border-border rounded-lg text-sm focus:ring-2 focus:ring-primary" /></div>
            </div>
            <div><label className="block text-xs font-medium text-muted-foreground mb-1">{t('common.address')}</label><input value={companyForm.address} onChange={e => setCompanyForm({ ...companyForm, address: e.target.value })} className="w-full px-3 py-2 border border-border rounded-lg text-sm focus:ring-2 focus:ring-primary" /></div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div><label className="block text-xs font-medium text-muted-foreground mb-1">{t('common.phone')}</label><input value={companyForm.phone} onChange={e => setCompanyForm({ ...companyForm, phone: e.target.value })} className="w-full px-3 py-2 border border-border rounded-lg text-sm focus:ring-2 focus:ring-primary" /></div>
              <div><label className="block text-xs font-medium text-muted-foreground mb-1">{t('common.email')}</label><input value={companyForm.email} onChange={e => setCompanyForm({ ...companyForm, email: e.target.value })} className="w-full px-3 py-2 border border-border rounded-lg text-sm focus:ring-2 focus:ring-primary" /></div>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div><label className="block text-xs font-medium text-muted-foreground mb-1">{t('settings.commercialRegistration')}</label><input value={companyForm.commercialRegistration} onChange={e => setCompanyForm({ ...companyForm, commercialRegistration: e.target.value })} className="w-full px-3 py-2 border border-border rounded-lg text-sm focus:ring-2 focus:ring-primary" /></div>
              <div>
                <label className="block text-xs font-medium text-muted-foreground mb-1">{isRTL ? 'نسبة التأمينات الاجتماعية (%)' : 'Social Insurance Rate (%)'}</label>
                <input
                  type="number"
                  min={0}
                  max={100}
                  step={0.1}
                  value={socialInsuranceInput}
                  onChange={e => setSocialInsuranceInput(e.target.value)}
                  className="w-full px-3 py-2 border border-border rounded-lg text-sm font-mono focus:ring-2 focus:ring-primary"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-muted-foreground mb-1">{isRTL ? 'الحد الأقصى لخصم الكاشير (%)' : 'Cashier Max Discount (%)'}</label>
                <input
                  type="number"
                  min={0}
                  max={100}
                  step={0.5}
                  value={cashierMaxDiscountInput}
                  onChange={e => setCashierMaxDiscountInput(e.target.value)}
                  className="w-full px-3 py-2 border border-border rounded-lg text-sm font-mono focus:ring-2 focus:ring-primary"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-muted-foreground mb-1">{isRTL ? 'أساس احتساب العمولة' : 'Commission Calculation Basis'}</label>
                <select value={companyForm.commissionBasis ?? 'sales'} onChange={e => setCompanyForm({ ...companyForm, commissionBasis: e.target.value as 'salary' | 'sales' })} className="w-full px-3 py-2 border border-border rounded-lg text-sm bg-card focus:ring-2 focus:ring-primary">
                  <option value="sales">{isRTL ? 'نسبة من مبيعات الموظف المرحّلة' : 'Percentage of Employee Posted Sales'}</option>
                  <option value="salary">{isRTL ? 'نسبة من الراتب الأساسي' : 'Percentage of Base Salary'}</option>
                </select>
              </div>
              <div>
                <label className="block text-xs font-medium text-muted-foreground mb-1">{isRTL ? 'الرقم الضريبي (VAT ID)' : 'Tax Registration Number'}</label>
                <input value={companyForm.taxId || ''} onChange={e => setCompanyForm({ ...companyForm, taxId: e.target.value })} dir="ltr" placeholder="e.g. 123-456-789" className="w-full px-3 py-2 border border-border rounded-lg text-sm font-mono focus:ring-2 focus:ring-primary" />
              </div>
              <div>
                <label className="block text-xs font-medium text-muted-foreground mb-1">{isRTL ? 'نسبة ضريبة القيمة المضافة (%)' : 'Default VAT Rate (%)'}</label>
                <input
                  type="number"
                  min={0}
                  max={100}
                  step={0.5}
                  value={vatRateInput}
                  onChange={e => setVatRateInput(e.target.value)}
                  className="w-full px-3 py-2 border border-border rounded-lg text-sm font-mono focus:ring-2 focus:ring-primary"
                />
              </div>
              <div className="flex items-center pt-5">
                <label className="flex items-center gap-2 text-sm text-foreground cursor-pointer">
                  <input
                    type="checkbox"
                    checked={Boolean(companyForm.pricesIncludeVat)}
                    onChange={e => setCompanyForm({ ...companyForm, pricesIncludeVat: e.target.checked })}
                    className="rounded border-border"
                  />
                  <span>{isRTL ? 'أسعار الأصناف شاملة لضريبة القيمة المضافة' : 'Catalog Prices Include VAT'}</span>
                </label>
              </div>
            </div>
            <button onClick={handleSaveCompany} className="flex items-center gap-2 px-4 py-2 bg-primary text-primary-foreground rounded-lg text-sm font-medium hover:bg-primary/90">
              <Save size={16} /> {t('settings.saveChanges')}
            </button>
          </div>

          {canEditSettings && (
            <div className="mt-6 pt-6 border-t border-border space-y-4">
              <div className={`flex items-center justify-between gap-2 ${isRTL ? 'flex-row-reverse' : ''}`}>
                <div>
                  <h4 className="text-sm font-semibold text-foreground">{isRTL ? 'الفروع (Branches)' : 'Branches'}</h4>
                  <p className="text-xs text-muted-foreground">
                    {isRTL ? 'أضف فروع الشركة وبدّل الفرع النشط لتصفية الفواتير والخزائن.' : 'Add company branches and switch the active branch filter.'}
                  </p>
                </div>
                {state.data.activeBranchId && (
                  <button
                    type="button"
                    onClick={() => dispatch({ type: 'SET_ACTIVE_BRANCH', payload: { branchId: null, actorId: currentUser?.id } })}
                    className="px-2.5 py-1 border border-border rounded-lg text-xs text-muted-foreground hover:bg-accent"
                  >
                    {isRTL ? 'عرض كل الفروع' : 'All branches'}
                  </button>
                )}
              </div>

              <div className={`grid grid-cols-1 sm:grid-cols-3 gap-2 ${isRTL ? 'flex-row-reverse' : ''}`}>
                <input
                  value={branchNameEn}
                  onChange={e => setBranchNameEn(e.target.value)}
                  placeholder={isRTL ? 'اسم الفرع (EN)' : 'Branch Name (EN)'}
                  className="px-3 py-2 border border-border rounded-lg text-xs bg-background"
                />
                <input
                  value={branchNameAr}
                  onChange={e => setBranchNameAr(e.target.value)}
                  placeholder={isRTL ? 'اسم الفرع (AR)' : 'Branch Name (AR)'}
                  className="px-3 py-2 border border-border rounded-lg text-xs bg-background"
                />
                <div className="flex gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      const cleanEn = branchNameEn.trim() || branchNameAr.trim();
                      const cleanAr = branchNameAr.trim() || cleanEn;
                      if (!cleanEn) {
                        toast.error(isRTL ? 'أدخل اسم الفرع.' : 'Enter branch name.');
                        return;
                      }
                      if (editingBranch) {
                        dispatch({
                          type: 'UPDATE_BRANCH',
                          payload: { ...editingBranch, name: cleanEn, nameAr: cleanAr },
                        });
                        setEditingBranch(null);
                      } else {
                        dispatch({
                          type: 'ADD_BRANCH',
                          payload: {
                            id: generateId('br'),
                            name: cleanEn,
                            nameAr: cleanAr,
                            isActive: true,
                            createdAt: new Date().toISOString(),
                          },
                        });
                      }
                      setBranchNameEn('');
                      setBranchNameAr('');
                      toast.success(t('notifications.saved'));
                    }}
                    className="flex-1 px-3 py-2 bg-primary text-primary-foreground rounded-lg text-xs font-medium hover:bg-primary/90"
                  >
                    {editingBranch ? t('common.save') : (isRTL ? 'إضافة فرع' : 'Add Branch')}
                  </button>
                  {editingBranch && (
                    <button
                      type="button"
                      onClick={() => { setEditingBranch(null); setBranchNameEn(''); setBranchNameAr(''); }}
                      className="px-2.5 py-2 border border-border rounded-lg text-xs"
                    >
                      {t('common.cancel')}
                    </button>
                  )}
                </div>
              </div>

              {(state.data.branches || []).length === 0 ? (
                <p className="text-xs text-muted-foreground">{isRTL ? 'لا توجد فروع مضافة بعد (يعمل النظام كفرع واحد افتراضي).' : 'No branches defined yet (operating in single-branch mode).'}</p>
              ) : (
                <div className="divide-y divide-border border border-border rounded-lg">
                  {(state.data.branches || []).map(branch => {
                    const isActiveBranch = state.data.activeBranchId === branch.id;
                    const inUse =
                      state.data.salesInvoices.some(s => s.branchId === branch.id)
                      || state.data.purchaseInvoices.some(p => p.branchId === branch.id)
                      || state.data.treasuryAccounts.some(a => a.branchId === branch.id);
                    return (
                      <div key={branch.id} className={`flex flex-wrap items-center justify-between gap-2 px-3 py-2 text-xs ${isRTL ? 'flex-row-reverse' : ''}`}>
                        <div className="flex items-center gap-2">
                          <span className="font-medium text-foreground">{isRTL ? branch.nameAr : branch.name}</span>
                          {!branch.isActive && (
                            <span className="px-1.5 py-0.5 rounded bg-muted text-muted-foreground text-[10px]">{isRTL ? 'معطل' : 'Inactive'}</span>
                          )}
                          {isActiveBranch && (
                            <span className="px-1.5 py-0.5 rounded bg-primary/10 text-primary text-[10px] font-semibold">{isRTL ? 'الفرع النشط' : 'Active'}</span>
                          )}
                        </div>
                        <div className="flex items-center gap-1.5">
                          {branch.isActive && !isActiveBranch && (
                            <button
                              type="button"
                              onClick={() => dispatch({ type: 'SET_ACTIVE_BRANCH', payload: { branchId: branch.id, actorId: currentUser?.id } })}
                              className="px-2 py-1 rounded border border-border hover:bg-accent text-[11px]"
                            >
                              {isRTL ? 'تفعيل' : 'Select'}
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={() => { setEditingBranch(branch); setBranchNameEn(branch.name); setBranchNameAr(branch.nameAr); }}
                            className="p-1 text-primary hover:bg-primary/10 rounded"
                            title={t('common.edit')}
                          >
                            <Pencil size={13} />
                          </button>
                          <button
                            type="button"
                            onClick={() => dispatch({ type: 'UPDATE_BRANCH', payload: { ...branch, isActive: !branch.isActive } })}
                            className="px-2 py-1 rounded border border-border hover:bg-accent text-[11px]"
                          >
                            {branch.isActive ? (isRTL ? 'تعطيل' : 'Disable') : (isRTL ? 'تشغيل' : 'Enable')}
                          </button>
                          {!inUse && !isActiveBranch && (
                            <button
                              type="button"
                              onClick={() => dispatch({ type: 'DELETE_BRANCH', payload: branch.id })}
                              className="p-1 text-destructive hover:bg-destructive/10 rounded"
                              title={t('common.delete')}
                            >
                              <Trash2 size={13} />
                            </button>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {/* Invoice Designer */}
      {tab === 'invoice' && (
        <div className="grid grid-cols-1 xl:grid-cols-2 gap-4">
          {/* Editor */}
          <div className="space-y-4">
            {/* Logo & brand */}
            <div className="bg-card rounded-xl border border-border p-5">
              <h3 className="text-sm font-semibold text-foreground mb-3">{t('settings.brandLogo')}</h3>
              <div className={`flex items-center gap-4 ${isRTL ? 'flex-row-reverse' : ''}`}>
                <div className="w-24 h-24 rounded-lg border border-dashed border-border flex items-center justify-center bg-muted/40 overflow-hidden flex-shrink-0">
                  {designForm.logo ? (
                    <img src={designForm.logo} alt="logo" className="w-full h-full object-contain" />
                  ) : (
                    <ImageIcon size={28} className="text-muted-foreground/50" />
                  )}
                </div>
                <div className="space-y-2">
                  <label className="inline-flex items-center gap-1.5 px-3 py-2 bg-primary text-primary-foreground rounded-lg text-sm font-medium hover:bg-primary/90 cursor-pointer">
                    <Upload size={14} /> {t('settings.uploadLogo')}
                    <input type="file" accept="image/*" onChange={handleLogoUpload} className="hidden" />
                  </label>
                  {designForm.logo && (
                    <button onClick={() => setDesignForm(prev => ({ ...prev, logo: '' }))} className="block text-xs text-destructive hover:underline">{t('settings.removeLogo')}</button>
                  )}
                  <p className="text-[11px] text-muted-foreground">{t('settings.logoHint')}</p>
                </div>
              </div>
              <div className={`flex items-center gap-4 mt-4 ${isRTL ? 'flex-row-reverse' : ''}`}>
                <label className={`flex items-center gap-2 text-sm text-muted-foreground ${isRTL ? 'flex-row-reverse' : ''}`}>
                  <input type="checkbox" checked={designForm.showLogo} onChange={e => setDesignForm({ ...designForm, showLogo: e.target.checked })} /> {t('settings.showLogo')}
                </label>
                <div className={`flex items-center gap-2 ${isRTL ? 'flex-row-reverse' : ''}`}>
                  <span className="text-sm text-muted-foreground">{t('settings.accentColor')}</span>
                  <input type="color" value={designForm.accentColor} onChange={e => setDesignForm({ ...designForm, accentColor: e.target.value })} className="w-9 h-8 rounded border border-border bg-card cursor-pointer" />
                </div>
              </div>
            </div>

            {/* Visual invoice builder: the values are persisted in InvoiceDesign.layout. */}
            <div className="bg-card rounded-xl border border-border p-5 space-y-4">
              <div>
                <h3 className="text-sm font-semibold text-foreground">{isRTL ? 'مصمم شكل الفاتورة' : 'Visual invoice designer'}</h3>
                <p className="text-xs text-muted-foreground mt-1">{isRTL ? 'اسحب الأقسام لتغيير ترتيبها، ثم عدّل المقاسات والخطوط.' : 'Drag sections to reorder them, then adjust sizing and typography.'}</p>
              </div>
              <div className="space-y-1">
                {invoiceLayout.sectionOrder.map(section => (
                  <div key={section} draggable onClick={() => setSelectedSection(section)} onDragStart={() => setDraggedSection(section)} onDragOver={event => event.preventDefault()} onDrop={() => moveSection(section)}
                    className={`flex items-center gap-2 px-3 py-2 rounded-lg border cursor-grab ${draggedSection === section || selectedSection === section ? 'border-primary bg-primary/10' : 'border-border bg-muted/20'}`}>
                    <GripVertical size={16} className="text-muted-foreground" />
                    <span className="text-sm text-foreground">{sectionLabels[section]}</span>
                  </div>
                ))}
              </div>
              <div className="rounded-lg border border-dashed border-primary/50 bg-primary/5 p-3">
                <p className="text-xs font-semibold text-foreground mb-2">{isRTL ? `خصائص: ${sectionLabels[selectedSection]}` : `Properties: ${sectionLabels[selectedSection]}`}</p>
                <div className="grid grid-cols-2 gap-3">
                  <label className="text-xs text-muted-foreground">{isRTL ? 'العرض' : 'Width'}
                    <input type="range" min="30" max="100" value={invoiceLayout.sectionStyles?.[selectedSection]?.width ?? 100} onChange={event => updateSectionStyle({ width: Number(event.target.value) })} className="mt-2 w-full" />
                  </label>
                  <label className="text-xs text-muted-foreground">{isRTL ? 'المسافة الداخلية' : 'Padding'}
                    <input type="range" min="0" max="32" value={invoiceLayout.sectionStyles?.[selectedSection]?.padding ?? 0} onChange={event => updateSectionStyle({ padding: Number(event.target.value) })} className="mt-2 w-full" />
                  </label>
                  <label className="text-xs text-muted-foreground">{isRTL ? 'لون الخلفية' : 'Background'}
                    <input type="color" value={invoiceLayout.sectionStyles?.[selectedSection]?.backgroundColor || '#ffffff'} onChange={event => updateSectionStyle({ backgroundColor: event.target.value })} className="mt-1 block h-9 w-full rounded border border-border" />
                  </label>
                  <label className="text-xs text-muted-foreground">{isRTL ? 'لون النص' : 'Text colour'}
                    <input type="color" value={invoiceLayout.sectionStyles?.[selectedSection]?.textColor || '#000000'} onChange={event => updateSectionStyle({ textColor: event.target.value })} className="mt-1 block h-9 w-full rounded border border-border" />
                  </label>
                </div>
                <div className={`flex gap-4 mt-3 text-xs ${isRTL ? 'flex-row-reverse' : ''}`}>
                  <label className="flex items-center gap-1.5"><input type="checkbox" checked={!invoiceLayout.sectionStyles?.[selectedSection]?.hidden} onChange={event => updateSectionStyle({ hidden: !event.target.checked })} /> {isRTL ? 'إظهار القسم' : 'Show section'}</label>
                  <select value={invoiceLayout.sectionStyles?.[selectedSection]?.align || 'start'} onChange={event => updateSectionStyle({ align: event.target.value as 'start' | 'center' | 'end' })} className="border border-border rounded px-2 py-1 bg-card">
                    <option value="start">{isRTL ? 'بداية' : 'Start'}</option><option value="center">{isRTL ? 'منتصف' : 'Center'}</option><option value="end">{isRTL ? 'نهاية' : 'End'}</option>
                  </select>
                </div>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <label className="text-xs text-muted-foreground">{isRTL ? 'نوع الخط' : 'Font family'}
                  <select value={invoiceLayout.fontFamily} onChange={event => updateInvoiceLayout({ fontFamily: event.target.value })} className="mt-1 w-full px-3 py-2 border border-border rounded-lg bg-card text-sm">
                    <option value="Arial, sans-serif">Arial</option><option value="Tahoma, sans-serif">Tahoma</option><option value="'Times New Roman', serif">Times New Roman</option><option value="'Courier New', monospace">Courier New</option>
                  </select>
                </label>
                <label className="text-xs text-muted-foreground">{isRTL ? 'حجم الخط العام' : 'Base font size'}
                  <input type="range" min="10" max="18" value={invoiceLayout.baseFontSize} onChange={event => updateInvoiceLayout({ baseFontSize: Number(event.target.value) })} className="mt-2 w-full" />
                </label>
                <label className="text-xs text-muted-foreground">{isRTL ? 'ارتفاع الرأس' : 'Header height'}
                  <input type="range" min="70" max="220" value={invoiceLayout.headerHeight} onChange={event => updateInvoiceLayout({ headerHeight: Number(event.target.value) })} className="mt-2 w-full" />
                </label>
                <label className="text-xs text-muted-foreground">{isRTL ? 'عرض مربع الشعار' : 'Logo box width'}
                  <input type="range" min="80" max="300" value={invoiceLayout.logoWidth} onChange={event => updateInvoiceLayout({ logoWidth: Number(event.target.value) })} className="mt-2 w-full" />
                </label>
                <label className="text-xs text-muted-foreground">{isRTL ? 'لون رأس جدول الأصناف' : 'Items header colour'}
                  <input type="color" value={invoiceLayout.tableHeaderColor} onChange={event => updateInvoiceLayout({ tableHeaderColor: event.target.value })} className="mt-1 block h-9 w-full rounded border border-border" />
                </label>
                <label className="text-xs text-muted-foreground">{isRTL ? 'لون عناوين الإجماليات' : 'Totals label colour'}
                  <input type="color" value={invoiceLayout.totalsLabelColor} onChange={event => updateInvoiceLayout({ totalsLabelColor: event.target.value })} className="mt-1 block h-9 w-full rounded border border-border" />
                </label>
              </div>
              <label className={`flex items-center gap-2 text-sm text-muted-foreground ${isRTL ? 'flex-row-reverse' : ''}`}>
                <input type="checkbox" checked={invoiceLayout.showFooter} onChange={event => updateInvoiceLayout({ showFooter: event.target.checked })} /> {isRTL ? 'إظهار تذييل الفاتورة' : 'Show invoice footer'}
              </label>
            </div>

            {/* Company info */}
            <div className="bg-card rounded-xl border border-border p-5">
              <h3 className="text-sm font-semibold text-foreground mb-3">{t('settings.company')}</h3>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div><label className="block text-xs text-muted-foreground mb-1">{t('settings.companyName')} EN</label><input value={companyForm.name} onChange={e => setCompanyForm({ ...companyForm, name: e.target.value })} className="w-full px-3 py-2 border border-border rounded-lg text-sm focus:ring-2 focus:ring-primary" /></div>
                <div><label className="block text-xs text-muted-foreground mb-1">{t('settings.companyName')} AR</label><input value={companyForm.nameAr} onChange={e => setCompanyForm({ ...companyForm, nameAr: e.target.value })} dir="rtl" className="w-full px-3 py-2 border border-border rounded-lg text-sm focus:ring-2 focus:ring-primary" /></div>
                <div className="sm:col-span-2"><label className="block text-xs text-muted-foreground mb-1">{t('common.address')}</label><input value={companyForm.address} onChange={e => setCompanyForm({ ...companyForm, address: e.target.value })} className="w-full px-3 py-2 border border-border rounded-lg text-sm focus:ring-2 focus:ring-primary" /></div>
                <div><label className="block text-xs text-muted-foreground mb-1">{t('common.phone')}</label><input value={companyForm.phone} onChange={e => setCompanyForm({ ...companyForm, phone: e.target.value })} dir="ltr" className="w-full px-3 py-2 border border-border rounded-lg text-sm focus:ring-2 focus:ring-primary" /></div>
                <div><label className="block text-xs text-muted-foreground mb-1">{t('common.email')}</label><input value={companyForm.email} onChange={e => setCompanyForm({ ...companyForm, email: e.target.value })} dir="ltr" className="w-full px-3 py-2 border border-border rounded-lg text-sm focus:ring-2 focus:ring-primary" /></div>
              </div>
            </div>

            {/* Extra fields */}
            <div className="bg-card rounded-xl border border-border p-5">
              <h3 className="text-sm font-semibold text-foreground mb-3">{t('settings.invoiceFields')}</h3>
              <div className="space-y-3">
                <label className={`flex items-center gap-2 text-sm text-muted-foreground ${isRTL ? 'flex-row-reverse' : ''}`}>
                  <input type="checkbox" checked={designForm.showSalesPerson} onChange={e => setDesignForm({ ...designForm, showSalesPerson: e.target.checked })} /> {t('settings.showSalesPerson')}
                </label>
                <label className={`flex items-center gap-2 text-sm text-muted-foreground ${isRTL ? 'flex-row-reverse' : ''}`}>
                  <input type="checkbox" checked={designForm.showPreviousBalance} onChange={e => setDesignForm({ ...designForm, showPreviousBalance: e.target.checked })} /> {t('settings.showPreviousBalance')}
                </label>
                <label className={`flex items-center gap-2 text-sm text-muted-foreground ${isRTL ? 'flex-row-reverse' : ''}`}>
                  <input type="checkbox" checked={designForm.showManagement} onChange={e => setDesignForm({ ...designForm, showManagement: e.target.checked })} /> {t('settings.showManagement')}
                </label>
                {designForm.showManagement && (
                  <input value={designForm.managementName} onChange={e => setDesignForm({ ...designForm, managementName: e.target.value })} placeholder={t('settings.managementName')} className="w-full px-3 py-2 border border-border rounded-lg text-sm focus:ring-2 focus:ring-primary" />
                )}
                {([1, 2] as const).map(n => {
                  const key = (n === 1 ? 'customField1' : 'customField2') as 'customField1' | 'customField2';
                  const cf = designForm[key];
                  return (
                    <div key={n} className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                      <input value={cf.labelEn} onChange={e => setDesignForm({ ...designForm, [key]: { ...cf, labelEn: e.target.value } })} placeholder={`${t('settings.customField')} ${n} EN`} className="px-3 py-2 border border-border rounded-lg text-sm focus:ring-2 focus:ring-primary" />
                      <input value={cf.labelAr} onChange={e => setDesignForm({ ...designForm, [key]: { ...cf, labelAr: e.target.value } })} dir="rtl" placeholder={`${t('settings.customField')} ${n} AR`} className="px-3 py-2 border border-border rounded-lg text-sm focus:ring-2 focus:ring-primary" />
                      <input value={cf.value} onChange={e => setDesignForm({ ...designForm, [key]: { ...cf, value: e.target.value } })} placeholder={t('settings.value')} className="px-3 py-2 border border-border rounded-lg text-sm focus:ring-2 focus:ring-primary" />
                    </div>
                  );
                })}
                {(designForm.customFields || []).map((field, index) => (
                  <div key={`custom-${index}`} className="grid grid-cols-1 sm:grid-cols-[1fr_1fr_1fr_auto] gap-2">
                    <input value={field.labelEn} onChange={e => updateCustomField(index, { labelEn: e.target.value })} placeholder="Field name EN" className="px-3 py-2 border border-border rounded-lg text-sm" />
                    <input value={field.labelAr} onChange={e => updateCustomField(index, { labelAr: e.target.value })} dir="rtl" placeholder="اسم الحقل" className="px-3 py-2 border border-border rounded-lg text-sm" />
                    <input value={field.value} onChange={e => updateCustomField(index, { value: e.target.value })} placeholder={t('settings.value')} className="px-3 py-2 border border-border rounded-lg text-sm" />
                    <button type="button" onClick={() => removeCustomField(index)} className="p-2 rounded-lg text-destructive hover:bg-destructive/10" title={t('common.delete')}><Trash2 size={16} /></button>
                  </div>
                ))}
                <button type="button" onClick={addCustomField} className="inline-flex items-center gap-1.5 px-3 py-2 text-sm rounded-lg border border-primary text-primary hover:bg-primary/10"><Plus size={15} /> {isRTL ? 'إضافة خانة' : 'Add field'}</button>
              </div>
            </div>

            {/* Footer & texts */}
            <div className="bg-card rounded-xl border border-border p-5">
              <h3 className="text-sm font-semibold text-foreground mb-3">{t('settings.footerTexts')}</h3>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div><label className="block text-xs text-muted-foreground mb-1">{t('settings.thankYou')} EN</label><input value={designForm.thankYouEn} onChange={e => setDesignForm({ ...designForm, thankYouEn: e.target.value })} className="w-full px-3 py-2 border border-border rounded-lg text-sm focus:ring-2 focus:ring-primary" /></div>
                <div><label className="block text-xs text-muted-foreground mb-1">{t('settings.thankYou')} AR</label><input value={designForm.thankYouAr} onChange={e => setDesignForm({ ...designForm, thankYouAr: e.target.value })} dir="rtl" className="w-full px-3 py-2 border border-border rounded-lg text-sm focus:ring-2 focus:ring-primary" /></div>
                <div><label className="block text-xs text-muted-foreground mb-1">{t('settings.footerText')} EN</label><input value={designForm.footerTextEn} onChange={e => setDesignForm({ ...designForm, footerTextEn: e.target.value })} className="w-full px-3 py-2 border border-border rounded-lg text-sm focus:ring-2 focus:ring-primary" /></div>
                <div><label className="block text-xs text-muted-foreground mb-1">{t('settings.footerText')} AR</label><input value={designForm.footerTextAr} onChange={e => setDesignForm({ ...designForm, footerTextAr: e.target.value })} dir="rtl" className="w-full px-3 py-2 border border-border rounded-lg text-sm focus:ring-2 focus:ring-primary" /></div>
              </div>
            </div>

            {/* Editable labels */}
            <details className="bg-card rounded-xl border border-border p-5">
              <summary className="text-sm font-semibold text-foreground cursor-pointer">{t('settings.staticTexts')}</summary>
              <p className="text-[11px] text-muted-foreground mt-1 mb-3">{t('settings.staticTextsHint')}</p>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                {([
                  ['saleTitle', t('settings.lblSaleTitle')],
                  ['invoiceNo', t('settings.lblInvoiceNo')],
                  ['date', t('settings.lblDate')],
                  ['time', t('settings.lblTime')],
                  ['customer', t('settings.lblCustomer')],
                  ['previousBalance', t('settings.lblPreviousBalance')],
                  ['seller', t('settings.lblSeller')],
                  ['product', t('settings.lblProduct')],
                  ['code', t('settings.lblCode')],
                  ['qty', t('settings.lblQty')],
                  ['price', t('settings.lblPrice')],
                  ['total', t('settings.lblTotal')],
                  ['grandTotal', t('settings.lblGrandTotal')],
                  ['totalDue', t('settings.lblTotalDue')],
                  ['paid', t('settings.lblPaid')],
                  ['remaining', t('settings.lblRemaining')],
                  ['net', t('settings.lblNet')],
                ] as const).map(([base, label]) => {
                  const ekey = `${base}${isRTL ? 'Ar' : 'En'}` as keyof InvoiceDesign['labels'];
                  return (
                    <div key={base}>
                      <label className="block text-[11px] text-muted-foreground mb-1">{label}</label>
                      <input value={designForm.labels[ekey] || ''} onChange={e => setLabel(ekey, e.target.value)} dir={isRTL ? 'rtl' : 'ltr'} className="w-full px-3 py-1.5 border border-border rounded-lg text-sm focus:ring-2 focus:ring-primary" />
                    </div>
                  );
                })}
              </div>
            </details>

            <div className={`flex gap-2 ${isRTL ? 'flex-row-reverse' : ''}`}>
              <button onClick={handleSaveDesign} className="flex items-center gap-2 px-4 py-2 bg-primary text-primary-foreground rounded-lg text-sm font-medium hover:bg-primary/90">
                <Save size={16} /> {t('settings.saveChanges')}
              </button>
              <button onClick={() => setDesignForm(invoiceDesign)} className="px-4 py-2 border border-border rounded-lg text-sm text-muted-foreground hover:bg-accent">{t('common.cancel')}</button>
            </div>
          </div>

          {/* Google Sheets-style invoice board */}
          <div className="xl:sticky xl:top-4 self-start">
            <p className="text-xs text-muted-foreground mb-2">{isRTL ? 'ورقة تصميم الفاتورة — مثل Google Sheets' : 'Invoice design sheet — Google Sheets style'}</p>
            <InvoiceSpreadsheetDesigner value={resolveInvoiceSpreadsheetTemplate(designForm.spreadsheet)} onChange={spreadsheet => setDesignForm(previous => ({ ...previous, spreadsheet }))} />
          </div>
        </div>
      )}

      {/* AI Settings (Platform Admin Only) */}
      {tab === 'ai' && isPlatformAdmin && <PlatformAdminAIPanel />}

      {/* Account Security */}
      {tab === 'account' && (
        <div className="max-w-xl">
          <form onSubmit={handleChangeAccountPassword} className="bg-card rounded-xl border border-border p-6 space-y-4">
            <h3 className="text-lg font-semibold text-foreground flex items-center gap-2">
              <Lock size={18} className="text-primary" />
              {isRTL ? 'تغيير كلمة المرور' : 'Change Password'}
            </h3>
            <p className="text-xs text-muted-foreground">
              {isRTL
                ? 'أدخل كلمة السر الحالية ثم كلمة السر الجديدة (8 أحرف على الأقل).'
                : 'Enter your current password followed by your new password (minimum 8 characters).'}
            </p>
            <div>
              <label className="block text-xs font-medium text-muted-foreground mb-1">
                {isRTL ? 'كلمة السر الحالية' : 'Current Password'}
              </label>
              <input
                type="password"
                value={oldPassword}
                onChange={e => setOldPassword(e.target.value)}
                required
                dir="ltr"
                className="w-full px-3 py-2 border border-border rounded-lg text-sm focus:ring-2 focus:ring-primary"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-muted-foreground mb-1">
                {isRTL ? 'كلمة السر الجديدة' : 'New Password'}
              </label>
              <input
                type="password"
                value={newAccountPassword}
                onChange={e => setNewAccountPassword(e.target.value)}
                minLength={8}
                required
                dir="ltr"
                className="w-full px-3 py-2 border border-border rounded-lg text-sm focus:ring-2 focus:ring-primary"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-muted-foreground mb-1">
                {isRTL ? 'تأكيد كلمة السر الجديدة' : 'Confirm New Password'}
              </label>
              <input
                type="password"
                value={confirmAccountPassword}
                onChange={e => setConfirmAccountPassword(e.target.value)}
                minLength={8}
                required
                dir="ltr"
                className="w-full px-3 py-2 border border-border rounded-lg text-sm focus:ring-2 focus:ring-primary"
              />
            </div>
            <button
              type="submit"
              disabled={changingPassword}
              className="flex items-center gap-2 px-4 py-2 bg-primary text-primary-foreground rounded-lg text-sm font-medium hover:bg-primary/90 disabled:opacity-50"
            >
              <Save size={16} />
              {isRTL ? 'تحديث كلمة السر' : 'Update Password'}
            </button>
          </form>
        </div>
      )}

      {/* Users */}
      {tab === 'users' && (
        <div className="space-y-4">
          <div className={`flex items-center justify-between gap-3 ${isRTL ? 'flex-row-reverse' : ''}`}>
            <p className="text-sm text-muted-foreground">{t('settings.usersDesc')}</p>
            <button onClick={openAddUser} className="flex items-center gap-1.5 px-4 py-2 bg-primary text-primary-foreground rounded-lg text-sm font-medium hover:bg-primary/90 flex-shrink-0">
              <Plus size={16} /> {isRTL ? 'إضافة حساب موظف' : 'Add Employee Account'}
            </button>
          </div>
          <div className="bg-card rounded-xl border border-border overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead><tr className="bg-muted/50">
                  <th className={`px-4 py-3 text-xs font-semibold text-muted-foreground uppercase ${isRTL ? 'text-right' : 'text-left'}`}>{t('common.name')}</th>
                    <th className={`px-4 py-3 text-xs font-semibold text-muted-foreground uppercase ${isRTL ? 'text-right' : 'text-left'}`}>{t('common.email')}</th>
                    <th className={`px-4 py-3 text-xs font-semibold text-muted-foreground uppercase ${isRTL ? 'text-right' : 'text-left'}`}>{t('settings.linkedEmployee')}</th>
                    <th className={`px-4 py-3 text-xs font-semibold text-muted-foreground uppercase ${isRTL ? 'text-right' : 'text-left'}`}>{t('common.role')}</th>
                  <th className={`px-4 py-3 text-xs font-semibold text-muted-foreground uppercase ${isRTL ? 'text-right' : 'text-left'}`}>{t('common.status')}</th>
                  <th className={`px-4 py-3 text-xs font-semibold text-muted-foreground uppercase ${isRTL ? 'text-right' : 'text-left'}`}>{t('common.actions')}</th>
                </tr></thead>
                <tbody className="divide-y divide-border">
                  {users.length === 0 && (
                    <tr><td colSpan={6} className="px-4 py-8 text-center text-sm text-muted-foreground">{isRTL ? 'لا يوجد مستخدمون' : 'No users yet'}</td></tr>
                  )}
                  {users.map(u => (
                    <tr key={u.id} className="hover:bg-muted/50 transition-colors">
                      <td className="px-4 py-3 font-medium text-foreground">
                        {u.name}
                        {u.id === currentUser?.id && <span className="ml-2 text-[10px] text-primary">({isRTL ? 'أنت' : 'you'})</span>}
                      </td>
                      <td className="px-4 py-3 text-muted-foreground">{u.email}</td>
                      <td className="px-4 py-3">
                        {(() => {
                          const emp = employees.find(e => e.userId === u.id);
                          return emp
                            ? <span className="text-xs font-medium text-foreground">{isRTL ? emp.nameAr : emp.name}</span>
                            : <span className="text-xs text-muted-foreground/60">{t('settings.unlinkedEmployee')}</span>;
                        })()}
                      </td>
                      <td className="px-4 py-3"><span className="text-xs px-2 py-0.5 rounded-full bg-primary/10 text-primary">{roleLabel(u.role)}</span></td>
                      <td className="px-4 py-3"><span className={`text-xs px-2 py-0.5 rounded-full ${u.isActive ? 'bg-emerald-50 dark:bg-emerald-950/50 text-emerald-600 dark:text-emerald-400' : 'bg-red-50 dark:bg-red-950/50 text-red-600 dark:text-red-400'}`}>{u.isActive ? t('common.active') : t('common.inactive')}</span></td>
                      <td className="px-4 py-3">
                        <div className={`flex gap-1 ${isRTL ? 'flex-row-reverse' : ''}`}>
                          <button onClick={() => openEditUser(u)} className="p-1.5 rounded hover:bg-primary/10 text-primary" title={t('common.edit')}><Pencil size={14} /></button>
                          {u.role === 'owner' ? (
                            <span className="p-1.5 text-muted-foreground" title={t('settings.cannotDeleteOwner')}><Lock size={14} /></span>
                          ) : (
                            <button onClick={() => handleDeleteUser(u)} className="p-1.5 rounded hover:bg-destructive/10 text-red-600 dark:text-red-400" title={t('common.delete')}><Trash2 size={14} /></button>
                          )}
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* Roles */}
      {tab === 'roles' && (
        <div className="space-y-4">
          <div className={`flex items-center justify-between gap-3 ${isRTL ? 'flex-row-reverse' : ''}`}>
            <p className="text-sm text-muted-foreground">{t('settings.rolesDesc')}</p>
            <button onClick={openAddRole} className="flex items-center gap-1.5 px-4 py-2 bg-primary text-primary-foreground rounded-lg text-sm font-medium hover:bg-primary/90 flex-shrink-0">
              <Plus size={16} /> {t('settings.addRole')}
            </button>
          </div>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            {roles.map(r => {
              const allowed = PERMISSION_MODULES.filter(m => r.id === 'owner' || r.permissions[m]?.view);
              return (
                <div key={r.id} className="bg-card rounded-xl border border-border p-4">
                  <div className={`flex items-start justify-between gap-2 ${isRTL ? 'flex-row-reverse' : ''}`}>
                    <div className={isRTL ? 'text-right' : ''}>
                      <div className={`flex items-center gap-2 ${isRTL ? 'flex-row-reverse' : ''}`}>
                        <h4 className="font-semibold text-foreground">{isRTL ? r.nameAr : r.name}</h4>
                        {r.isSystem && <span className="text-[10px] px-1.5 py-0.5 rounded-full bg-muted text-muted-foreground">{t('settings.systemRole')}</span>}
                      </div>
                      <p className="text-xs text-muted-foreground mt-0.5">{(isRTL ? r.descriptionAr : r.description) || ''}</p>
                    </div>
                    <div className={`flex gap-1 flex-shrink-0 ${isRTL ? 'flex-row-reverse' : ''}`}>
                      {r.id === 'owner' ? (
                        <span className="p-1.5 text-muted-foreground"><Lock size={14} /></span>
                      ) : (
                        <>
                          <button onClick={() => openEditRole(r)} className="p-1.5 rounded hover:bg-primary/10 text-primary"><Pencil size={14} /></button>
                          {!r.isSystem && (
                            <button onClick={() => handleDeleteRole(r)} className="p-1.5 rounded hover:bg-destructive/10 text-red-600 dark:text-red-400"><Trash2 size={14} /></button>
                          )}
                        </>
                      )}
                    </div>
                  </div>
                  <div className={`flex flex-wrap gap-1 mt-3 ${isRTL ? 'justify-end' : ''}`}>
                    {r.id === 'owner' ? (
                      <span className="text-[11px] px-2 py-0.5 rounded-full bg-emerald-50 dark:bg-emerald-950/50 text-emerald-600 dark:text-emerald-400">{t('settings.fullAccess')}</span>
                    ) : allowed.length === 0 ? (
                      <span className="text-[11px] text-muted-foreground">{t('permissions.noAccess')}</span>
                    ) : allowed.map(m => (
                      <span key={m} className="text-[11px] px-2 py-0.5 rounded-full bg-primary/10 text-primary">{moduleLabel(m)}</span>
                    ))}
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* Language */}
      {tab === 'language' && (
        <div className="bg-card rounded-xl border border-border p-6 max-w-md">
          <h3 className="text-lg font-semibold text-foreground mb-4">{t('settings.language')}</h3>
          <div className="space-y-3">
            <button
              onClick={() => i18n.changeLanguage('en')}
              className={`w-full p-4 rounded-xl border-2 text-left transition-colors ${i18n.language === 'en' ? 'border-primary bg-primary/10' : 'border-border hover:border-muted-foreground/30'}`}
            >
              <div className="flex items-center justify-between">
                <span className="font-medium text-foreground">{t('common.english')}</span>
                {i18n.language === 'en' && <CheckCircle size={20} className="text-primary" />}
              </div>
            </button>
            <button
              onClick={() => i18n.changeLanguage('ar')}
              className={`w-full p-4 rounded-xl border-2 text-left transition-colors ${i18n.language === 'ar' ? 'border-primary bg-primary/10' : 'border-border hover:border-muted-foreground/30'}`}
            >
              <div className="flex items-center justify-between">
                <span className="font-medium text-foreground">{t('common.arabic')}</span>
                {i18n.language === 'ar' && <CheckCircle size={20} className="text-primary" />}
              </div>
            </button>
          </div>
        </div>
      )}

      {/* Backup & System Tools */}
      {tab === 'backup' && (
        <div className="space-y-4 max-w-md">
          <div className="bg-card rounded-xl border border-border p-6">
            <h3 className="text-lg font-semibold text-foreground mb-2 flex items-center gap-2">
              <Store size={18} className="text-indigo-600" />
              <span>{isRTL ? 'تهيئة قطاع النشاط التجاري (Vertical Templates)' : 'Business Sector Configuration'}</span>
            </h3>
            <p className="text-xs text-muted-foreground mb-4">
              {isRTL
                ? 'تخصيص الحقول والتنبيهات والواجهة تلقائيًا حسب قطاع عملك (ملابس، سوبرماركت، صيانة، إلكترونيات...)'
                : 'Customize fields, alerts, and UI workflows to match your store sector (clothing, supermarket, repair, electronics...).'}
            </p>
            <button onClick={() => setShowSectorModal(true)} className="flex items-center gap-2 px-4 py-2 bg-indigo-600 text-white rounded-lg text-sm font-medium hover:bg-indigo-700">
              <Store size={16} /> {isRTL ? 'اختيار وتخصيص القطاع' : 'Configure Sector'}
            </button>
          </div>

          <div className="bg-card rounded-xl border border-border p-6">
            <h3 className="text-lg font-semibold text-foreground mb-2 flex items-center gap-2">
              <DollarSign size={18} className="text-emerald-600" />
              <span>{isRTL ? 'جرد ومطابقة الخزينة والنقدية' : 'Cash Drawer Audit & Reconciliation'}</span>
            </h3>
            <p className="text-xs text-muted-foreground mb-4">
              {isRTL
                ? 'مقارنة النقدية الفعلية بالدفتري وتسوية العجز أو الزيادة آليًا عبر قيد اليومية'
                : 'Compare counted physical cash against book balance and automatically post variance journal entries.'}
            </p>
            <button onClick={() => setShowCashAuditModal(true)} className="flex items-center gap-2 px-4 py-2 bg-emerald-600 text-white rounded-lg text-sm font-medium hover:bg-emerald-700">
              <DollarSign size={16} /> {isRTL ? 'فتح شاشة جرد الخزينة' : 'Open Cash Audit'}
            </button>
          </div>

          {isOwner && (
            <div className="bg-card rounded-xl border border-border p-6">
              <h3 className="text-lg font-semibold text-foreground mb-2 flex items-center gap-2">
                <RefreshCw size={18} className="text-amber-600" />
                <span>{isRTL ? 'أدوات صيانة قاعدة البيانات والسنة المالية' : 'Database & Fiscal Year Maintenance'}</span>
              </h3>
              <p className="text-xs text-muted-foreground mb-4">
                {isRTL
                  ? 'مسح الفواتير والحركات لبداية سنة جديدة مع الحفاظ على بطاقات الأصناف والعملاء والموردين'
                  : 'Clear transactions for a new fiscal year while preserving items, customers, and suppliers.'}
              </p>
              <button onClick={() => setShowDbMaintenanceModal(true)} className="flex items-center gap-2 px-4 py-2 border border-amber-600 text-amber-700 dark:text-amber-400 rounded-lg text-sm font-medium hover:bg-amber-50 dark:hover:bg-amber-950/30">
                <RefreshCw size={16} /> {isRTL ? 'أدوات الصيانة والتنظيف' : 'Open Maintenance Tools'}
              </button>
            </div>
          )}

          {canEditSettings && (
            <>
              <div className="bg-card rounded-xl border border-border p-6">
                <h3 className="text-lg font-semibold text-foreground mb-4">{t('settings.backupData')}</h3>
                <p className="text-sm text-muted-foreground mb-4">{t('settings.backupDesc')}</p>
                <button onClick={handleExport} className="flex items-center gap-2 px-4 py-2 bg-primary text-primary-foreground rounded-lg text-sm font-medium hover:bg-primary/90">
                  <Download size={16} /> {t('settings.backupData')}
                </button>
              </div>
              <div className="bg-card rounded-xl border border-border p-6">
                <h3 className="text-lg font-semibold text-foreground mb-4">{t('settings.restoreData')}</h3>
                <p className="text-sm text-muted-foreground mb-4">{t('settings.restoreDesc')}</p>
                <button onClick={() => { setRestoreConfirmed(false); setShowImportModal(true); }} className="flex items-center gap-2 px-4 py-2 border border-primary text-primary rounded-lg text-sm font-medium hover:bg-primary/10">
                  <Upload size={16} /> {t('settings.restoreData')}
                </button>
              </div>
            </>
          )}

          {isOwner && (
            <div className="bg-amber-50 dark:bg-amber-950/50 rounded-xl border border-amber-200 dark:border-amber-800 p-6">
              <h3 className="text-lg font-semibold text-amber-600 dark:text-amber-400 mb-4">{t('settings.resetToZero')}</h3>
              <p className="text-sm text-amber-800 dark:text-amber-200 mb-4">{t('settings.resetToZeroDesc')}</p>
              <button onClick={handleResetToZero} className="flex items-center gap-2 px-4 py-2 bg-amber-600 text-white rounded-lg text-sm font-medium hover:bg-amber-700">
                <RotateCcw size={16} /> {t('settings.resetToZero')}
              </button>
            </div>
          )}
        </div>
      )}

      {/* License Settings */}
      {tab === 'license' && (
        <div className="max-w-2xl">
          <LicenseSettings />
        </div>
      )}

      {/* Cloud Sync Settings */}
      {tab === 'sync' && (
        <CloudSyncSettings />
      )}

      {/* User Modal */}
      {showUserModal && (
        <div role="dialog" aria-modal="true" className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/40">
          <div className="bg-card rounded-xl shadow-xl w-full max-w-sm">
            <div className={`p-5 border-b border-border flex items-center justify-between ${isRTL ? 'flex-row-reverse' : ''}`}>
              <h3 className="text-lg font-semibold">{editingUser ? t('settings.editUser') : t('settings.addUser')}</h3>
              <button onClick={() => setShowUserModal(false)} className="p-1.5 rounded hover:bg-accent"><X size={18} /></button>
            </div>
            <div className="p-5 space-y-3">
              <div><label className="block text-xs text-muted-foreground mb-1">{t('common.name')}</label><input value={userForm.name} onChange={e => setUserForm({ ...userForm, name: e.target.value })} className="w-full px-3 py-2 border border-border rounded-lg text-sm focus:ring-2 focus:ring-primary" /></div>
              <div>
                <label className="block text-xs text-muted-foreground mb-1">{t('common.email')}</label>
                <input value={userForm.email} onChange={e => setUserForm({ ...userForm, email: e.target.value })} disabled={!!editingUser} dir="ltr" className="w-full px-3 py-2 border border-border rounded-lg text-sm focus:ring-2 focus:ring-primary disabled:opacity-60" />
              </div>
              {!editingUser && (
                <div>
                  <label className="block text-xs text-muted-foreground mb-1">{t('settings.password')}</label>
                  <input type="password" value={userPassword} onChange={e => setUserPassword(e.target.value)} dir="ltr" className="w-full px-3 py-2 border border-border rounded-lg text-sm focus:ring-2 focus:ring-primary" />
                </div>
              )}
              <div><label className="block text-xs text-muted-foreground mb-1">{t('common.role')}</label>
                {editingUser?.role === 'owner' ? (
                  <div className={`flex items-center gap-2 px-3 py-2 border border-border rounded-lg text-sm bg-muted/50 text-muted-foreground ${isRTL ? 'flex-row-reverse' : ''}`}>
                    <Lock size={14} /> {roleLabel('owner')}
                  </div>
                ) : (
                  <select value={userForm.role} onChange={e => setUserForm({ ...userForm, role: e.target.value as User['role'] })} className="w-full px-3 py-2 border border-border rounded-lg text-sm focus:ring-2 focus:ring-primary bg-card">
                    {assignableRoles.map(r => (
                      <option key={r.id} value={r.id}>{isRTL ? r.nameAr : r.name}</option>
                    ))}
                  </select>
                )}
              </div>
              {editingUser && (
                <label className={`flex items-center gap-2 text-sm text-muted-foreground ${isRTL ? 'flex-row-reverse' : ''}`}>
                  <input type="checkbox" checked={!!userForm.isActive} onChange={e => setUserForm({ ...userForm, isActive: e.target.checked })} />
                  {t('common.active')}
                </label>
              )}
              {userError && <p className="text-xs text-destructive">{userError}</p>}
              <div className={`flex justify-end gap-3 ${isRTL ? 'flex-row-reverse' : ''}`}>
                <button onClick={() => setShowUserModal(false)} disabled={savingUser} className="px-4 py-2 border border-border rounded-lg text-sm text-muted-foreground disabled:opacity-50">{t('common.cancel')}</button>
                <button onClick={() => void handleSaveUser()} disabled={savingUser} className="px-4 py-2 bg-primary text-primary-foreground rounded-lg text-sm font-medium hover:bg-primary/90 disabled:opacity-50">
                  {savingUser ? (isRTL ? 'جارٍ الحفظ...' : 'Saving...') : t('common.save')}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Role Modal */}
      {showRoleModal && (
        <div role="dialog" aria-modal="true" className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/40 overflow-y-auto">
          <div className="bg-card rounded-xl shadow-xl w-full max-w-2xl my-8">
            <div className={`p-5 border-b border-border flex items-center justify-between ${isRTL ? 'flex-row-reverse' : ''}`}>
              <h3 className="text-lg font-semibold">{editingRole ? t('settings.editRole') : t('settings.addRole')}</h3>
              <button onClick={() => setShowRoleModal(false)} className="p-1.5 rounded hover:bg-accent"><X size={18} /></button>
            </div>
            <div className="p-5 space-y-4">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div><label className="block text-xs text-muted-foreground mb-1">{t('settings.roleName')} EN</label><input value={roleForm.name} onChange={e => setRoleForm({ ...roleForm, name: e.target.value })} className="w-full px-3 py-2 border border-border rounded-lg text-sm focus:ring-2 focus:ring-primary" /></div>
                <div><label className="block text-xs text-muted-foreground mb-1">{t('settings.roleName')} AR</label><input value={roleForm.nameAr} onChange={e => setRoleForm({ ...roleForm, nameAr: e.target.value })} dir="rtl" className="w-full px-3 py-2 border border-border rounded-lg text-sm focus:ring-2 focus:ring-primary" /></div>
              </div>
              <div>
                <div className={`flex items-center justify-between mb-2 ${isRTL ? 'flex-row-reverse' : ''}`}>
                  <label className="block text-xs font-medium text-muted-foreground">{t('settings.permissions')}</label>
                  <button
                    onClick={handleSuggestPermissions}
                    disabled={suggesting}
                    className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium bg-primary-container text-on-primary-container hover:brightness-110 transition-all disabled:opacity-60"
                  >
                    <Sparkles size={14} /> {suggesting ? t('settings.suggesting') : t('settings.suggestPermissions')}
                  </button>
                </div>
                <div className="border border-border rounded-lg overflow-x-auto">
                  <table className="w-full text-sm">
                    <thead><tr className="bg-muted/50">
                      <th className={`px-3 py-2 text-xs font-semibold text-muted-foreground ${isRTL ? 'text-right' : 'text-left'}`}>{t('settings.module')}</th>
                      {PERMISSION_ACTIONS.map(a => (
                        <th key={a} className="px-3 py-2 text-xs font-semibold text-muted-foreground text-center">{actionLabel(a)}</th>
                      ))}
                    </tr></thead>
                    <tbody className="divide-y divide-border">
                      {PERMISSION_MODULES.map(m => (
                        <tr key={m} className="hover:bg-muted/30">
                          <td className={`px-3 py-2 font-medium text-foreground ${isRTL ? 'text-right' : 'text-left'}`}>{moduleLabel(m)}</td>
                          {PERMISSION_ACTIONS.map(a => (
                            <td key={a} className="px-3 py-2 text-center">
                              <input
                                type="checkbox"
                                checked={roleForm.permissions[m][a]}
                                onChange={() => toggleRolePerm(m, a)}
                                className="w-4 h-4 accent-primary cursor-pointer"
                              />
                            </td>
                          ))}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
              {roleError && <p className="text-xs text-destructive">{roleError}</p>}
              <div className={`flex justify-end gap-3 ${isRTL ? 'flex-row-reverse' : ''}`}>
                <button onClick={() => setShowRoleModal(false)} className="px-4 py-2 border border-border rounded-lg text-sm text-muted-foreground">{t('common.cancel')}</button>
                <button onClick={handleSaveRole} className="px-4 py-2 bg-primary text-primary-foreground rounded-lg text-sm font-medium hover:bg-primary/90">{t('common.save')}</button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Import Modal */}
      {showImportModal && (
        <div role="dialog" aria-modal="true" className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/40">
          <div className="bg-card rounded-xl shadow-xl w-full max-w-lg">
            <div className={`p-5 border-b border-border flex items-center justify-between ${isRTL ? 'flex-row-reverse' : ''}`}>
              <h3 className="text-lg font-semibold">{t('settings.restoreData')}</h3>
              <button onClick={() => { setShowImportModal(false); setRestoreConfirmed(false); }} className="p-1.5 rounded hover:bg-accent"><X size={18} /></button>
            </div>
            <div className="p-5 space-y-4">
              <div className="rounded-xl bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-800 p-3 text-xs text-rose-800 dark:text-rose-200 space-y-1">
                <p className="font-semibold">
                  {isRTL
                    ? 'تحذير: استعادة النسخة الاحتياطية ستستبدل جميع بيانات الشركة الحالية محليًا وعلى السحابة بشكل فوري!'
                    : 'Warning: Restoring a backup will immediately replace ALL current company data locally and in the cloud!'}
                </p>
                <p>
                  {isRTL
                    ? 'ملاحظة: حسابات دخول المستخدمين تُدار في نظام المصادقة السحابي وليست ضمن ملف النسخة الاحتياطية.'
                    : 'Note: User login accounts are stored in cloud authentication and are NOT replaced or included inside the backup JSON.'}
                </p>
              </div>
              <div>
                <label className="block text-xs text-muted-foreground mb-1">{t('settings.chooseFile')}</label>
                <input
                  type="file"
                  accept=".json,.esbak,application/json"
                  onChange={e => handleImportFile(e.target.files?.[0])}
                  className="w-full text-sm text-muted-foreground file:mr-3 file:px-3 file:py-1.5 file:rounded-lg file:border-0 file:text-sm file:font-medium file:bg-primary file:text-primary-foreground hover:file:bg-primary/90 cursor-pointer"
                />
              </div>
              <div>
                <label className="block text-xs text-muted-foreground mb-1">{t('settings.pasteBackup')}</label>
                <textarea value={importText} onChange={e => setImportText(e.target.value)} className="w-full h-32 px-3 py-2 border border-border rounded-lg text-sm focus:ring-2 focus:ring-primary font-mono text-xs" />
              </div>
              <label className={`flex items-center gap-2 p-2.5 rounded-lg border border-border bg-muted/30 text-xs text-foreground cursor-pointer ${isRTL ? 'flex-row-reverse text-right' : ''}`}>
                <input
                  type="checkbox"
                  checked={restoreConfirmed}
                  onChange={e => setRestoreConfirmed(e.target.checked)}
                />
                <span>
                  {isRTL
                    ? 'أدرك أن هذا الإجراء سيستبدل جميع بيانات الشركة الحالية بالنسخة المختارة.'
                    : 'I understand this will overwrite all current company data with the selected backup.'}
                </span>
              </label>
              <div className={`flex justify-end gap-3 ${isRTL ? 'flex-row-reverse' : ''}`}>
                <button onClick={() => { setShowImportModal(false); setRestoreConfirmed(false); }} className="px-4 py-2 border border-border rounded-lg text-sm text-muted-foreground">{t('common.cancel')}</button>
                <button onClick={() => void handleImport()} disabled={!importText.trim() || !restoreConfirmed || restoringBackup} className="px-4 py-2 bg-rose-600 hover:bg-rose-700 text-white rounded-lg text-sm font-medium disabled:opacity-50">
                  {restoringBackup ? (isRTL ? 'جارٍ الاستعادة...' : 'Restoring...') : t('settings.restoreData')}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Reset to Zero Confirmation Modal */}
      {showResetToZeroModal && (
        <div role="dialog" aria-modal="true" className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/50 backdrop-blur-sm">
          <div className="bg-card rounded-2xl shadow-xl border border-border w-full max-w-md overflow-hidden">
            <div className={`p-5 border-b border-border flex items-center justify-between ${isRTL ? 'flex-row-reverse' : ''}`}>
              <div className="flex items-center gap-2 text-rose-600 dark:text-rose-400">
                <RotateCcw size={20} />
                <h3 className="text-lg font-bold">{t('settings.resetToZero')}</h3>
              </div>
              <button
                type="button"
                disabled={resettingToZero}
                onClick={() => setShowResetToZeroModal(false)}
                className="p-1.5 rounded hover:bg-accent disabled:opacity-50"
              >
                <X size={18} />
              </button>
            </div>
            <div className="p-5 space-y-4">
              <p className="text-sm text-foreground leading-relaxed">
                {t('settings.resetToZeroConfirm')}
              </p>
              <div className="rounded-xl bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-800 p-3 text-xs text-rose-800 dark:text-rose-200 space-y-1">
                <p className="font-semibold">
                  {isRTL
                    ? 'سيتم مسح جميع الأصناف والفئات والعملاء والموردين والفواتير والمخزون والخزينة والقيود والموظفين محليًا وعلى السحابة.'
                    : 'All items, categories, customers, suppliers, invoices, stock, treasury, journals, and HR records will be cleared locally and in the cloud.'}
                </p>
                <p>
                  {isRTL
                    ? 'لن يتأثر حساب الدخول أو أعضاء الفريق أو الترخيص المفعّل.'
                    : 'Your login account, team members, and active license will remain intact.'}
                </p>
              </div>
              <label className={`flex items-center gap-2.5 p-3 rounded-xl border border-border bg-muted/30 text-xs text-foreground cursor-pointer ${isRTL ? 'flex-row-reverse text-right' : ''}`}>
                <input
                  type="checkbox"
                  checked={preserveCompanyOnReset}
                  onChange={(e) => setPreserveCompanyOnReset(e.target.checked)}
                  disabled={resettingToZero}
                  className="rounded border-border"
                />
                <span>
                  {isRTL
                    ? 'الإبقاء على اسم وإعدادات الشركة وتصميم الفاتورة (موصى به عند إعادة البدء بمنتجات جديدة)'
                    : 'Keep company profile settings and invoice design (recommended when starting fresh)'}
                </span>
              </label>
              <div className={`flex justify-end gap-2 pt-2 ${isRTL ? 'flex-row-reverse' : ''}`}>
                <button
                  type="button"
                  disabled={resettingToZero}
                  onClick={() => setShowResetToZeroModal(false)}
                  className="px-4 py-2 border border-border rounded-xl text-sm text-muted-foreground hover:bg-accent disabled:opacity-50"
                >
                  {t('common.cancel')}
                </button>
                <button
                  type="button"
                  disabled={resettingToZero}
                  onClick={() => void confirmResetToZero()}
                  className="px-4 py-2 bg-rose-600 hover:bg-rose-700 text-white rounded-xl text-sm font-bold disabled:opacity-50 flex items-center gap-2"
                >
                  <RotateCcw size={15} className={resettingToZero ? 'animate-spin' : ''} />
                  <span>{resettingToZero ? (isRTL ? 'جاري التصفير...' : 'Resetting...') : t('settings.resetToZero')}</span>
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Modals */}
      <SectorProfileModal isOpen={showSectorModal} onClose={() => setShowSectorModal(false)} />
      <DatabaseMaintenanceModal isOpen={showDbMaintenanceModal} onClose={() => setShowDbMaintenanceModal(false)} />
      <CashAuditModal isOpen={showCashAuditModal} onClose={() => setShowCashAuditModal(false)} />
    </div>
  );
}

function CheckCircle({ size, className }: { size: number; className?: string }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" className={className}>
      <path d="M22 11.08V12a10 10 0 1 1-5.93-9.14" /><polyline points="22 4 12 14.01 9 11.01" />
    </svg>
  );
}
