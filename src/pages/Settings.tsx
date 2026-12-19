import { saveFile } from '@/services/saveFile';
import { lazy, Suspense, useState, useEffect, useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { toast } from 'sonner';
import {
  Save,
  Upload,
  Download,
  RotateCcw,
  Building2,
  Globe,
  Database,
  Users,
  Shield,
  Plus,
  Trash2,
  Sparkles,
  Lock,
  Pencil,
  ReceiptText,
  Store,
  DollarSign,
  RefreshCw,
  Cloud,
  KeyRound,
  CheckCircle2,
  AlertTriangle,
} from 'lucide-react';
import { LicenseSettings } from '@/components/settings/LicenseSettings';
import { useApp } from '@/context/AppContext';
import { useAuth } from '@/context/AuthContext';
import { forceOverwriteTenantState, generateId, parseAndMigrateBackupState } from '@/db';
import { parseStrictNumber } from '@/lib/validation';
import { round2 } from '@/lib/money';
import { resetCompanyDatabaseAsync } from '@/services/databaseMaintenance';
import { createSignedBackup, isCompleteStoreBackup, restoreSignedBackup } from '@/db/backup';
import { getPlatformAdminStatus } from '@/services/ai/providers';
import { PlatformAdminAIPanel } from '@/components/settings/PlatformAdminAIPanel';
import * as authService from '@/services/auth';
import * as rolesService from '@/services/roles';
import type { User, UserRole, AuditLogEntry, Branch } from '@/types';
import type { RoleDefinition, RolePermissions, PermissionModule, PermissionAction } from '@/types/permissions';
import { PERMISSION_MODULES, PERMISSION_ACTIONS, emptyPermissions, normalizePermissions, summarizeModuleAccess } from '@/types/permissions';
import { aiManager } from '@/services/ai';
import { SectorProfileModal } from '@/components/sectors/SectorProfileModal';
import { DatabaseMaintenanceModal } from '@/components/database/DatabaseMaintenanceModal';
import { CashAuditModal } from '@/components/cashAudit/CashAuditModal';
import { CloudSyncSettings } from '@/components/settings/CloudSyncSettings';
import { PageHeader } from '@/components/ui/PageHeader';
import { StatusBadge } from '@/components/ui/StatusBadge';
import { StateFeedback } from '@/components/ui/StateFeedback';
import { CodeToken } from '@/components/ui/CodeToken';
import { Button } from '@/components/ui/button';
import { ModalShell } from '@/components/ui/ModalShell';

const InvoiceDesignerWorkspace = lazy(() =>
  import('@/components/invoice/InvoiceDesignerWorkspace').then(m => ({ default: m.InvoiceDesignerWorkspace })),
);

export function Settings() {
  const { t, i18n } = useTranslation();
  const isRTL = i18n.language === 'ar';
  const { state, dispatch, replaceState, readOnly, mandatoryUpdateLock } = useApp();
  const { user: currentUser, roles, can, isOwner, reloadRoles } = useAuth();
  const { company, employees } = state.data;

  const canManageUsers = isOwner || can('users', 'view');
  const canEditUsers = isOwner || can('users', 'edit');
  const canEditSettings = isOwner || (can('settings', 'view') && can('settings', 'edit'));
  const canDesignInvoice = canEditSettings;

  const [tab, setTab] = useState<'company' | 'license' | 'invoice' | 'users' | 'roles' | 'backup' | 'language' | 'ai' | 'sync' | 'account'>('company');
  const [designerDirty, setDesignerDirty] = useState(false);
  const [pendingLeaveTab, setPendingLeaveTab] = useState<typeof tab | null>(null);
  const [oldPassword, setOldPassword] = useState('');
  const [newAccountPassword, setNewAccountPassword] = useState('');
  const [confirmAccountPassword, setConfirmAccountPassword] = useState('');
  const [changingPassword, setChangingPassword] = useState(false);
  const [companyForm, setCompanyForm] = useState({ ...company });
  const [socialInsuranceInput, setSocialInsuranceInput] = useState(String(company.socialInsuranceRate ?? 8));
  const [vatRateInput, setVatRateInput] = useState(String(Math.round(((company.vatRate ?? 0.14) * 100) * 100) / 100));
  const [cashierMaxDiscountInput, setCashierMaxDiscountInput] = useState(String(company.cashierMaxDiscountPercent ?? 10));
  const [users, setUsers] = useState<User[]>([]);
  const [showUserModal, setShowUserModal] = useState(false);
  const [userForm, setUserForm] = useState<Partial<User>>({ name: '', email: '', role: 'cashier', isActive: true });
  const [userPassword, setUserPassword] = useState('');
  const [userError, setUserError] = useState('');
  const [editingUser, setEditingUser] = useState<User | null>(null);
  const [importText, setImportText] = useState('');
  const [showImportModal, setShowImportModal] = useState(false);
  const [restoreConfirmed, setRestoreConfirmed] = useState(false);
  const restorePreview = useMemo(() => {
    if (!showImportModal || !importText.trim()) return null;
    try {
      const parsed = JSON.parse(importText);
      const data = parsed?.state ?? parsed;
      if (!isCompleteStoreBackup(data)) return null;
      return {
        name: String(data.company?.nameAr || data.company?.name || ''),
        items: data.items.length,
        sales: (data.salesInvoices ?? data.sales).length,
        purchases: (data.purchaseInvoices ?? data.purchases).length,
      };
    } catch { return null; }
  }, [importText, showImportModal]);
  const [restoringBackup, setRestoringBackup] = useState(false);
  const [showSectorModal, setShowSectorModal] = useState(false);
  const [showDbMaintenanceModal, setShowDbMaintenanceModal] = useState(false);
  const [showCashAuditModal, setShowCashAuditModal] = useState(false);
  const [showResetToZeroModal, setShowResetToZeroModal] = useState(false);
  const [resettingToZero, setResettingToZero] = useState(false);
  const [preserveCompanyOnReset, setPreserveCompanyOnReset] = useState(true);
  const [branchNameEn, setBranchNameEn] = useState('');
  const [branchZone, setBranchZone] = useState('');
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

  const handleSelectTab = (nextTab: typeof tab) => {
    if (tab === 'invoice' && nextTab !== 'invoice' && designerDirty) {
      setPendingLeaveTab(nextTab);
      return;
    }
    setTab(nextTab);
  };

  const handleResetToZero = () => {
    if (!isOwner) { toast.error(t('settings.errForbidden')); return; }
    if (readOnly || mandatoryUpdateLock) { toast.warning(isRTL ? 'التطبيق في وضع القراءة فقط.' : 'Application is in read-only mode.'); return; }
    setShowResetToZeroModal(true);
  };

  const confirmResetToZero = async () => {
    if (resettingToZero) return;
    if (!isOwner) { toast.error(t('settings.errForbidden')); return; }
    if (readOnly || mandatoryUpdateLock) { toast.warning(isRTL ? 'التطبيق في وضع القراءة فقط.' : 'Application is in read-only mode.'); return; }
    setResettingToZero(true);
    try {
      const res = await resetCompanyDatabaseAsync(
        state.data,
        { isOwner, readOnly, actorName: currentUser?.name || 'Owner' },
        { preserveCompanyProfile: preserveCompanyOnReset },
      );
      if (!replaceState(res.state, 'maintenance')) {
        toast.error(t('settings.errForbidden'));
        return;
      }
      setCompanyForm({ ...res.state.company });
      setSocialInsuranceInput(String(res.state.company.socialInsuranceRate ?? 8));
      setVatRateInput(String(Math.round(((res.state.company.vatRate ?? 0.14) * 100) * 100) / 100));
      setCashierMaxDiscountInput(String(res.state.company.cashierMaxDiscountPercent ?? 10));
      setShowResetToZeroModal(false);
      if (res.cloudSynced) {
        toast.success(
          isRTL
            ? 'تم تصفير كل بيانات الشركة محليًا وعلى قاعدة البيانات السحابية بنجاح.'
            : 'All company data was reset locally and in the cloud database.',
        );
      } else {
        toast.warning(isRTL ? 'تم التصفير محليًا فقط. راجع المزامنة.' : 'Reset saved locally only. Check sync.');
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
    if (!isOwner) { toast.error(t('settings.errForbidden')); return; }
    const data = await createSignedBackup(state.data);
    const fileName = `fatora_backup_${new Date().toISOString().split('T')[0]}.json`;
    const blob = new Blob([data], { type: 'application/json' });
    if (await saveFile(blob, fileName)) toast.success(t('settings.backupSuccess'));
  };

  const handleImportFile = (file: File | undefined) => {
    if (!file) return;
    const reader = new FileReader();
    setRestoreConfirmed(false);
    setImportText('');
    reader.onload = () => { setRestoreConfirmed(false); setImportText(String(reader.result || '')); };
    reader.onerror = () => toast.error(t('settings.importInvalid'));
    reader.readAsText(file);
  };

  const handleImport = async () => {
    if (!isOwner) { toast.error(t('settings.errForbidden')); return; }
    if (readOnly || mandatoryUpdateLock) { toast.warning(isRTL ? 'التطبيق في وضع القراءة فقط.' : 'Application is in read-only mode.'); return; }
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

      if (!isCompleteStoreBackup(JSON.parse(payload))) {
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

      // Restore business records without transferring a different store's license.
      migratedState.teamLicenseKey = state.data.teamLicenseKey;
      const forceRes = await forceOverwriteTenantState(migratedState, currentUser?.teamId ?? null);
      if (!forceRes.ok) {
        toast.error(forceRes.error || t('settings.importInvalid'));
        return;
      }
      if (!replaceState(migratedState, 'backup_restore')) {
        toast.error(t('settings.errForbidden'));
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
    } catch {
      toast.error(isRTL ? 'تعذرت الاستعادة. تحقق من الملف ومساحة التخزين.' : 'Restore failed. Check the file and available storage.');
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

  const inputClassName =
    'w-full px-3 py-2 border border-border rounded-lg text-sm bg-card text-foreground placeholder:text-muted-foreground focus:outline-none focus:ring-2 focus:ring-primary/30';

  return (
    <div className="space-y-6">
      <PageHeader
        title={t('nav.settings')}
        subtitle={
          isRTL
            ? 'إعدادات الشركة والفروع، الترخيص، مصمم الفاتورة، الصلاحيات، والنسخ الاحتياطي'
            : 'Configure company details, licensing, invoice designer, roles, and backups'
        }
      />

      {/* Tabs */}
      <div className="bg-surface-container-low rounded-xl border border-border/70 p-1 inline-flex flex-wrap gap-1 max-w-full">
        {tabs.map(tItem => (
          <button
            key={tItem.id}
            type="button"
            onClick={() => handleSelectTab(tItem.id as typeof tab)}
            className={`px-3.5 py-2 rounded-lg text-sm font-medium transition-colors flex items-center gap-1.5 ${
              tab === tItem.id
                ? 'bg-primary text-primary-foreground shadow-sm'
                : 'text-muted-foreground hover:text-foreground hover:bg-card'
            }`}
          >
            {tItem.icon}
            <span>{tItem.label}</span>
          </button>
        ))}
      </div>

      {/* Unsaved Invoice Designer Guard Modal */}
      {pendingLeaveTab && (
        <ModalShell
          open
          onClose={() => setPendingLeaveTab(null)}
          role="alertdialog"
          testId="designer-unsaved-leave-modal"
          showCloseButton={false}
          size="md"
          title={isRTL ? 'توجد تعديلات غير محفوظة في مصمم الفاتورة' : 'Unsaved Invoice Designer Changes'}
          icon={<AlertTriangle size={18} className="text-amber-600 dark:text-amber-400" />}
          footer={
            <div className="flex items-center justify-end gap-2">
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => setPendingLeaveTab(null)}
              >
                {isRTL ? 'البقاء في المصمم' : 'Stay in Designer'}
              </Button>
              <Button
                type="button"
                variant="destructive"
                size="sm"
                data-testid="confirm-leave-designer-btn"
                onClick={() => {
                  const next = pendingLeaveTab;
                  setPendingLeaveTab(null);
                  setDesignerDirty(false);
                  setTab(next);
                }}
              >
                {isRTL ? 'تجاهل التعديلات والمغادرة' : 'Discard & Leave'}
              </Button>
            </div>
          }
        >
          <p className="text-xs text-muted-foreground leading-relaxed">
            {isRTL
              ? 'إذا غادرت مصمم الفاتورة الآن، ستُفقد التعديلات التي لم تضغط «حفظ القالب» لها. القالب النشط سيظل كما هو.'
              : 'Leaving the Invoice Designer now will discard edits you have not saved yet. The active template remains unchanged.'}
          </p>
        </ModalShell>
      )}

      {/* Company Settings */}
      {tab === 'company' && (
        <div className="bg-card rounded-xl border border-border p-6 max-w-2xl">
          <h3 className="text-lg font-semibold text-foreground mb-4">{t('settings.company')}</h3>
          <div className="space-y-4">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div><label className="block text-xs font-medium text-muted-foreground mb-1">{t('settings.companyName')} EN</label><input value={companyForm.name} onChange={e => setCompanyForm({ ...companyForm, name: e.target.value })} className={inputClassName} /></div>
              <div><label className="block text-xs font-medium text-muted-foreground mb-1">{t('settings.companyName')} AR</label><input value={companyForm.nameAr} onChange={e => setCompanyForm({ ...companyForm, nameAr: e.target.value })} dir="rtl" className={inputClassName} /></div>
            </div>
            <div><label className="block text-xs font-medium text-muted-foreground mb-1">{t('common.address')}</label><input value={companyForm.address} onChange={e => setCompanyForm({ ...companyForm, address: e.target.value })} className={inputClassName} /></div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div><label className="block text-xs font-medium text-muted-foreground mb-1">{t('common.phone')}</label><input value={companyForm.phone} onChange={e => setCompanyForm({ ...companyForm, phone: e.target.value })} className={`${inputClassName} font-mono`} /></div>
              <div><label className="block text-xs font-medium text-muted-foreground mb-1">{t('common.email')}</label><input value={companyForm.email} onChange={e => setCompanyForm({ ...companyForm, email: e.target.value })} className={inputClassName} /></div>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div><label className="block text-xs font-medium text-muted-foreground mb-1">{t('settings.commercialRegistration')}</label><input value={companyForm.commercialRegistration} onChange={e => setCompanyForm({ ...companyForm, commercialRegistration: e.target.value })} className={`${inputClassName} font-mono`} /></div>
              <div>
                <label className="block text-xs font-medium text-muted-foreground mb-1">{isRTL ? 'نسبة التأمينات الاجتماعية (%)' : 'Social Insurance Rate (%)'}</label>
                <input
                  type="number"
                  min={0}
                  max={100}
                  step={0.1}
                  value={socialInsuranceInput}
                  onChange={e => setSocialInsuranceInput(e.target.value)}
                  className={`${inputClassName} font-mono`}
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
                  className={`${inputClassName} font-mono`}
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-muted-foreground mb-1">{isRTL ? 'أساس احتساب العمولة' : 'Commission Calculation Basis'}</label>
                <select value={companyForm.commissionBasis ?? 'sales'} onChange={e => setCompanyForm({ ...companyForm, commissionBasis: e.target.value as 'salary' | 'sales' })} className={inputClassName}>
                  <option value="sales">{isRTL ? 'نسبة من مبيعات الموظف المرحّلة' : 'Percentage of Employee Posted Sales'}</option>
                  <option value="salary">{isRTL ? 'نسبة من الراتب الأساسي' : 'Percentage of Base Salary'}</option>
                </select>
              </div>
              <div>
                <label className="block text-xs font-medium text-muted-foreground mb-1">{isRTL ? 'الرقم الضريبي (VAT ID)' : 'Tax Registration Number'}</label>
                <input value={companyForm.taxId || ''} onChange={e => setCompanyForm({ ...companyForm, taxId: e.target.value })} dir="ltr" placeholder="e.g. 123-456-789" className={`${inputClassName} font-mono`} />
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
                  className={`${inputClassName} font-mono`}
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
            <Button onClick={handleSaveCompany} className="gap-2">
              <Save size={16} />
              <span>{t('settings.saveChanges')}</span>
            </Button>
          </div>

          {canEditSettings && (
            <div className="mt-6 pt-6 border-t border-border space-y-4">
              <div className="flex items-center justify-between gap-2">
                <div>
                  <h4 className="text-sm font-semibold text-foreground">{isRTL ? 'الفروع (Branches)' : 'Branches'}</h4>
                  <p className="text-xs text-muted-foreground">
                    {isRTL ? 'أضف فروع الشركة وبدّل الفرع النشط لتصفية الفواتير والخزائن.' : 'Add company branches and switch the active branch filter.'}
                  </p>
                </div>
                {state.data.activeBranchId && (
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={() => dispatch({ type: 'SET_ACTIVE_BRANCH', payload: { branchId: null, actorId: currentUser?.id } })}
                  >
                    {isRTL ? 'عرض كل الفروع' : 'All branches'}
                  </Button>
                )}
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                <input
                  value={branchNameEn}
                  onChange={e => setBranchNameEn(e.target.value)}
                  placeholder={isRTL ? 'اسم الفرع (EN)' : 'Branch Name (EN)'}
                  className="px-3 py-2 border border-border rounded-lg text-xs bg-card text-foreground"
                />
                <input
                  value={branchNameAr}
                  onChange={e => setBranchNameAr(e.target.value)}
                  placeholder={isRTL ? 'اسم الفرع (AR)' : 'Branch Name (AR)'}
                  dir="rtl"
                  className="px-3 py-2 border border-border rounded-lg text-xs bg-card text-foreground"
                />
                <label className="flex flex-col gap-1 text-xs text-muted-foreground">
                  {isRTL ? 'توقيت الفرع (فارغ لاستخدام توقيت الجهاز)' : 'Branch time zone (blank uses device time)'}
                  <input
                    value={branchZone}
                    dir="ltr"
                    placeholder="Africa/Cairo"
                    onChange={e => setBranchZone(e.target.value)}
                    className="px-3 py-2 border border-border rounded-lg bg-card text-foreground font-mono"
                  />
                </label>
                <div className="flex gap-2">
                  <Button
                    type="button"
                    size="sm"
                    className="flex-1"
                    onClick={() => {
                      const cleanEn = branchNameEn.trim() || branchNameAr.trim();
                      const cleanAr = branchNameAr.trim() || cleanEn;
                      if (!cleanEn) {
                        toast.error(isRTL ? 'أدخل اسم الفرع.' : 'Enter branch name.');
                        return;
                      }
                      const timeZone = branchZone.trim() || undefined;
                      try {
                        new Intl.DateTimeFormat('en', { timeZone });
                      } catch {
                        toast.error(isRTL ? 'راجع المنطقة الزمنية، مثال Africa/Cairo' : 'Invalid time zone. Try Africa/Cairo.');
                        return;
                      }
                      if (editingBranch) {
                        dispatch({
                          type: 'UPDATE_BRANCH',
                          payload: { ...editingBranch, timeZone, name: cleanEn, nameAr: cleanAr },
                        });
                        setEditingBranch(null);
                      } else {
                        dispatch({
                          type: 'ADD_BRANCH',
                          payload: {
                            id: generateId('br'),
                            timeZone,
                            name: cleanEn,
                            nameAr: cleanAr,
                            isActive: true,
                            createdAt: new Date().toISOString(),
                          },
                        });
                      }
                      setBranchNameEn('');
                      setBranchNameAr('');
                      setBranchZone('');
                      toast.success(t('notifications.saved'));
                    }}
                  >
                    {editingBranch ? t('common.save') : (isRTL ? 'إضافة فرع' : 'Add Branch')}
                  </Button>
                  {editingBranch && (
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={() => {
                        setEditingBranch(null);
                        setBranchNameEn('');
                        setBranchNameAr('');
                        setBranchZone('');
                      }}
                    >
                      {t('common.cancel')}
                    </Button>
                  )}
                </div>
              </div>

              {(state.data.branches || []).length === 0 ? (
                <p className="text-xs text-muted-foreground">{isRTL ? 'لا توجد فروع مضافة بعد (يعمل النظام كفرع واحد افتراضي).' : 'No branches defined yet (operating in single-branch mode).'}</p>
              ) : (
                <div className="divide-y divide-border border border-border rounded-xl overflow-hidden">
                  {(state.data.branches || []).map(branch => {
                    const isActiveBranch = state.data.activeBranchId === branch.id;
                    const inUse =
                      state.data.salesInvoices.some(s => s.branchId === branch.id)
                      || state.data.purchaseInvoices.some(p => p.branchId === branch.id)
                      || state.data.treasuryAccounts.some(a => a.branchId === branch.id);
                    return (
                      <div key={branch.id} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2.5 text-xs hover:bg-surface-container-low">
                        <div className="flex items-center gap-2 flex-wrap">
                          <span className="font-medium text-foreground">{isRTL ? branch.nameAr : branch.name}</span>
                          {branch.timeZone && <CodeToken>{branch.timeZone}</CodeToken>}
                          {!branch.isActive && <StatusBadge tone="neutral" label={isRTL ? 'معطل' : 'Inactive'} />}
                          {isActiveBranch && <StatusBadge tone="success" label={isRTL ? 'الفرع النشط' : 'Active'} />}
                        </div>
                        <div className="flex items-center gap-1.5">
                          {branch.isActive && !isActiveBranch && (
                            <Button
                              type="button"
                              variant="outline"
                              size="sm"
                              className="h-7 px-2 text-[11px]"
                              onClick={() => dispatch({ type: 'SET_ACTIVE_BRANCH', payload: { branchId: branch.id, actorId: currentUser?.id } })}
                            >
                              {isRTL ? 'تفعيل' : 'Select'}
                            </Button>
                          )}
                          <Button
                            type="button"
                            variant="ghost"
                            size="icon"
                            className="h-7 w-7 text-primary hover:bg-primary/10"
                            onClick={() => {
                              setEditingBranch(branch);
                              setBranchNameEn(branch.name);
                              setBranchNameAr(branch.nameAr);
                              setBranchZone(branch.timeZone || '');
                            }}
                            title={t('common.edit')}
                            aria-label={t('common.edit')}
                          >
                            <Pencil size={13} />
                          </Button>
                          <Button
                            type="button"
                            variant="outline"
                            size="sm"
                            className="h-7 px-2 text-[11px]"
                            onClick={() => dispatch({ type: 'UPDATE_BRANCH', payload: { ...branch, isActive: !branch.isActive } })}
                          >
                            {branch.isActive ? (isRTL ? 'تعطيل' : 'Disable') : (isRTL ? 'تشغيل' : 'Enable')}
                          </Button>
                          {!inUse && !isActiveBranch && (
                            <Button
                              type="button"
                              variant="ghost"
                              size="icon"
                              className="h-7 w-7 text-destructive hover:bg-destructive/10"
                              onClick={() => dispatch({ type: 'DELETE_BRANCH', payload: branch.id })}
                              title={t('common.delete')}
                              aria-label={t('common.delete')}
                            >
                              <Trash2 size={13} />
                            </Button>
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

      {/* Invoice Designer (Click-Based Universal A4 + Compatibility Mode, Lazy-Loaded) */}
      {tab === 'invoice' && canDesignInvoice && (
        <Suspense
          fallback={
            <div className="bg-card border border-border rounded-xl p-10 flex items-center justify-center gap-2 text-sm text-muted-foreground">
              <RefreshCw size={16} className="animate-spin text-primary" />
              <span>{isRTL ? 'جارٍ تجهيز مصمم الفاتورة…' : 'Loading Invoice Designer…'}</span>
            </div>
          }
        >
          <InvoiceDesignerWorkspace onDirtyChange={setDesignerDirty} />
        </Suspense>
      )}

      {/* AI Settings (Platform Admin Only) */}
      {tab === 'ai' && isPlatformAdmin && <PlatformAdminAIPanel />}

      {/* Account Security */}
      {tab === 'account' && (
        <div className="max-w-xl">
          <form onSubmit={handleChangeAccountPassword} className="bg-card rounded-xl border border-border p-6 space-y-4">
            <h3 className="text-lg font-semibold text-foreground flex items-center gap-2">
              <Lock size={18} className="text-primary" />
              <span>{isRTL ? 'تغيير كلمة المرور' : 'Change Password'}</span>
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
                className={inputClassName}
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
                className={inputClassName}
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
                className={inputClassName}
              />
            </div>
            <Button type="submit" disabled={changingPassword} className="gap-2">
              <Save size={16} />
              <span>{isRTL ? 'تحديث كلمة السر' : 'Update Password'}</span>
            </Button>
          </form>
        </div>
      )}

      {/* Users */}
      {tab === 'users' && (
        <div className="space-y-4">
          <div className="flex items-center justify-between gap-3 flex-wrap">
            <p className="text-sm text-muted-foreground">{t('settings.usersDesc')}</p>
            <Button size="sm" onClick={openAddUser} className="gap-1.5 shrink-0">
              <Plus size={16} />
              <span>{isRTL ? 'إضافة حساب موظف' : 'Add Employee Account'}</span>
            </Button>
          </div>
          <div className="bg-card rounded-xl border border-border overflow-hidden">
            {users.length === 0 ? (
              <StateFeedback state="empty" title={isRTL ? 'لا يوجد مستخدمون' : 'No users yet'} />
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-sm">
                  <thead>
                    <tr className="bg-surface-container-low border-b border-border">
                      <th className="px-4 py-3 text-xs font-semibold text-muted-foreground uppercase text-start">{t('common.name')}</th>
                      <th className="px-4 py-3 text-xs font-semibold text-muted-foreground uppercase text-start">{t('common.email')}</th>
                      <th className="px-4 py-3 text-xs font-semibold text-muted-foreground uppercase text-start">{t('settings.linkedEmployee')}</th>
                      <th className="px-4 py-3 text-xs font-semibold text-muted-foreground uppercase text-start">{t('common.role')}</th>
                      <th className="px-4 py-3 text-xs font-semibold text-muted-foreground uppercase text-start">{t('common.status')}</th>
                      <th className="px-4 py-3 text-xs font-semibold text-muted-foreground uppercase text-end">{t('common.actions')}</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-border">
                    {users.map(u => (
                      <tr key={u.id} className="hover:bg-surface-container-low transition-colors">
                        <td className="px-4 py-3 font-medium text-foreground">
                          {u.name}
                          {u.id === currentUser?.id && (
                            <span className="ms-2 text-[10px] text-primary">({isRTL ? 'أنت' : 'you'})</span>
                          )}
                        </td>
                        <td className="px-4 py-3 text-muted-foreground font-mono text-xs">{u.email}</td>
                        <td className="px-4 py-3">
                          {(() => {
                            const emp = employees.find(e => e.userId === u.id);
                            return emp
                              ? <span className="text-xs font-medium text-foreground">{isRTL ? emp.nameAr : emp.name}</span>
                              : <span className="text-xs text-muted-foreground">{t('settings.unlinkedEmployee')}</span>;
                          })()}
                        </td>
                        <td className="px-4 py-3">
                          <StatusBadge tone="pending" label={roleLabel(u.role)} />
                        </td>
                        <td className="px-4 py-3">
                          <StatusBadge tone={u.isActive ? 'success' : 'error'} label={u.isActive ? t('common.active') : t('common.inactive')} />
                        </td>
                        <td className="px-4 py-3">
                          <div className="flex items-center justify-end gap-1">
                            <Button
                              variant="ghost"
                              size="icon"
                              className="h-8 w-8 text-primary hover:bg-primary/10"
                              onClick={() => openEditUser(u)}
                              title={t('common.edit')}
                              aria-label={t('common.edit')}
                            >
                              <Pencil size={14} />
                            </Button>
                            {u.role === 'owner' ? (
                              <span className="p-1.5 text-muted-foreground" title={t('settings.cannotDeleteOwner')}><Lock size={14} /></span>
                            ) : (
                              <Button
                                variant="ghost"
                                size="icon"
                                className="h-8 w-8 text-destructive hover:bg-destructive/10"
                                onClick={() => handleDeleteUser(u)}
                                title={t('common.delete')}
                                aria-label={t('common.delete')}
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
            )}
          </div>
        </div>
      )}

      {/* Roles */}
      {tab === 'roles' && (
        <div className="space-y-4">
          <div className="flex items-center justify-between gap-3 flex-wrap">
            <p className="text-sm text-muted-foreground">{t('settings.rolesDesc')}</p>
            <Button size="sm" onClick={openAddRole} className="gap-1.5 shrink-0">
              <Plus size={16} />
              <span>{t('settings.addRole')}</span>
            </Button>
          </div>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            {roles.map(r => {
              const allowed = PERMISSION_MODULES.filter(m => r.id === 'owner' || r.permissions[m]?.view);
              return (
                <div key={r.id} className="bg-card rounded-xl border border-border p-4">
                  <div className="flex items-start justify-between gap-2">
                    <div>
                      <div className="flex items-center gap-2 flex-wrap">
                        <h4 className="font-semibold text-foreground">{isRTL ? r.nameAr : r.name}</h4>
                        {r.isSystem && <StatusBadge tone="neutral" label={t('settings.systemRole')} />}
                      </div>
                      <p className="text-xs text-muted-foreground mt-0.5">{(isRTL ? r.descriptionAr : r.description) || ''}</p>
                    </div>
                    <div className="flex gap-1 shrink-0">
                      {r.id === 'owner' ? (
                        <span className="p-1.5 text-muted-foreground"><Lock size={14} /></span>
                      ) : (
                        <>
                          <Button
                            variant="ghost"
                            size="icon"
                            className="h-8 w-8 text-primary hover:bg-primary/10"
                            aria-label={isRTL ? 'تعديل الدور' : 'Edit role'}
                            onClick={() => openEditRole(r)}
                          >
                            <Pencil size={14} />
                          </Button>
                          {!r.isSystem && (
                            <Button
                              variant="ghost"
                              size="icon"
                              className="h-8 w-8 text-destructive hover:bg-destructive/10"
                              aria-label={isRTL ? 'حذف الدور' : 'Delete role'}
                              onClick={() => handleDeleteRole(r)}
                            >
                              <Trash2 size={14} />
                            </Button>
                          )}
                        </>
                      )}
                    </div>
                  </div>
                  <div className="flex flex-wrap gap-1.5 mt-3">
                    {r.id === 'owner' ? (
                      <StatusBadge tone="success" label={t('settings.fullAccess')} />
                    ) : allowed.length === 0 ? (
                      <span className="text-[11px] text-muted-foreground">{t('permissions.noAccess')}</span>
                    ) : (
                      allowed.map(m => {
                        const access = summarizeModuleAccess(r.permissions[m]);
                        const isViewOnly = access === 'view';
                        return (
                          <StatusBadge
                            key={m}
                            tone={isViewOnly ? 'neutral' : access === 'full' ? 'success' : 'pending'}
                            label={
                              isViewOnly
                                ? `${moduleLabel(m)} (${isRTL ? 'عرض فقط' : 'View only'})`
                                : moduleLabel(m)
                            }
                          />
                        );
                      })
                    )}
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
              type="button"
              onClick={() => i18n.changeLanguage('en')}
              className={`w-full p-4 rounded-xl border-2 text-start transition-colors ${i18n.language === 'en' ? 'border-primary bg-primary/10' : 'border-border hover:bg-surface-container-low'}`}
            >
              <div className="flex items-center justify-between">
                <span className="font-medium text-foreground">{t('common.english')}</span>
                {i18n.language === 'en' && <CheckCircle2 size={20} className="text-primary" />}
              </div>
            </button>
            <button
              type="button"
              onClick={() => i18n.changeLanguage('ar')}
              className={`w-full p-4 rounded-xl border-2 text-start transition-colors ${i18n.language === 'ar' ? 'border-primary bg-primary/10' : 'border-border hover:bg-surface-container-low'}`}
            >
              <div className="flex items-center justify-between">
                <span className="font-medium text-foreground">{t('common.arabic')}</span>
                {i18n.language === 'ar' && <CheckCircle2 size={20} className="text-primary" />}
              </div>
            </button>
          </div>
        </div>
      )}

      {/* Backup & System Tools */}
      {tab === 'backup' && (
        <div className="space-y-6 max-w-4xl">
          {/* Group 1: Store & Operations */}
          <section className="space-y-3">
            <h3 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
              {isRTL ? 'التشغيل وتهيئة المتجر' : 'Operations & Store Setup'}
            </h3>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <div className="bg-card rounded-xl border border-border p-5 flex flex-col justify-between gap-4">
                <div>
                  <h4 className="text-base font-semibold text-foreground mb-1.5 flex items-center gap-2">
                    <Store size={18} className="text-primary" />
                    <span>{isRTL ? 'تهيئة قطاع النشاط التجاري (Vertical Templates)' : 'Business Sector Configuration'}</span>
                  </h4>
                  <p className="text-xs text-muted-foreground leading-relaxed">
                    {isRTL
                      ? 'تخصيص الحقول والتنبيهات والواجهة تلقائيًا حسب قطاع عملك (ملابس، سوبرماركت، صيانة، إلكترونيات...)'
                      : 'Customize fields, alerts, and UI workflows to match your store sector (clothing, supermarket, repair, electronics...).'}
                  </p>
                </div>
                <Button onClick={() => setShowSectorModal(true)} className="gap-2 w-fit">
                  <Store size={15} />
                  <span>{isRTL ? 'اختيار وتخصيص القطاع' : 'Configure Sector'}</span>
                </Button>
              </div>

              <div className="bg-card rounded-xl border border-border p-5 flex flex-col justify-between gap-4">
                <div>
                  <h4 className="text-base font-semibold text-foreground mb-1.5 flex items-center gap-2">
                    <DollarSign size={18} className="text-emerald-600 dark:text-emerald-400" />
                    <span>{isRTL ? 'جرد ومطابقة الخزينة والنقدية' : 'Cash Drawer Audit & Reconciliation'}</span>
                  </h4>
                  <p className="text-xs text-muted-foreground leading-relaxed">
                    {isRTL
                      ? 'مقارنة النقدية الفعلية بالدفتري وتسوية العجز أو الزيادة آليًا عبر قيد اليومية'
                      : 'Compare counted physical cash against book balance and automatically post variance journal entries.'}
                  </p>
                </div>
                <Button
                  onClick={() => setShowCashAuditModal(true)}
                  className="gap-2 w-fit bg-emerald-600 hover:bg-emerald-700 text-white"
                >
                  <DollarSign size={15} />
                  <span>{isRTL ? 'فتح شاشة جرد الخزينة' : 'Open Cash Audit'}</span>
                </Button>
              </div>
            </div>
          </section>

          {/* Group 2: Backup & Recovery */}
          {isOwner && (
            <section className="space-y-3">
              <h3 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                {isRTL ? 'النسخ الاحتياطي والاستعادة' : 'Backup & Recovery'}
              </h3>
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <div className="bg-card rounded-xl border border-border p-5 flex flex-col justify-between gap-4">
                  <div>
                    <h4 className="text-base font-semibold text-foreground mb-1.5">{t('settings.backupData')}</h4>
                    <p className="text-xs text-muted-foreground leading-relaxed">{t('settings.backupDesc')}</p>
                  </div>
                  <Button onClick={handleExport} className="gap-2 w-fit">
                    <Download size={15} />
                    <span>{t('settings.backupData')}</span>
                  </Button>
                </div>
                <div className="bg-card rounded-xl border border-border p-5 flex flex-col justify-between gap-4">
                  <div>
                    <h4 className="text-base font-semibold text-foreground mb-1.5">{t('settings.restoreData')}</h4>
                    <p className="text-xs text-muted-foreground leading-relaxed">{t('settings.restoreDesc')}</p>
                  </div>
                  <Button
                    variant="outline"
                    onClick={() => {
                      setImportText('');
                      setRestoreConfirmed(false);
                      setShowImportModal(true);
                    }}
                    className="gap-2 w-fit border-primary/40 text-primary hover:bg-primary/10"
                  >
                    <Upload size={15} />
                    <span>{t('settings.restoreData')}</span>
                  </Button>
                </div>
              </div>
            </section>
          )}

          {/* Group 3: Danger & Fiscal Maintenance Zone */}
          {isOwner && (
            <section
              data-testid="settings-danger-zone"
              className="rounded-2xl border border-destructive/30 bg-destructive/5 p-5 space-y-4"
            >
              <div className="flex items-center gap-2">
                <AlertTriangle size={18} className="text-destructive shrink-0" />
                <div>
                  <h3 className="text-sm font-bold text-destructive">
                    {isRTL ? 'منطقة الصيانة والتصفير الحساسة' : 'Danger & Fiscal Maintenance Zone'}
                  </h3>
                  <p className="text-xs text-muted-foreground">
                    {isRTL
                      ? 'عمليات إقفال السنة المالية أو تصفير البيانات لا يمكن التراجع عنها تلقائياً — احتفظ بنسخة احتياطية أولاً.'
                      : 'Fiscal resets and full database clears are high-impact actions — export a signed backup first.'}
                  </p>
                </div>
              </div>
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <div className="bg-card rounded-xl border border-amber-500/30 p-5 flex flex-col justify-between gap-4">
                  <div>
                    <h4 className="text-base font-semibold text-foreground mb-1.5 flex items-center gap-2">
                      <RefreshCw size={17} className="text-amber-600 dark:text-amber-400" />
                      <span>{isRTL ? 'أدوات صيانة قاعدة البيانات والسنة المالية' : 'Database & Fiscal Year Maintenance'}</span>
                    </h4>
                    <p className="text-xs text-muted-foreground leading-relaxed">
                      {isRTL
                        ? 'مسح الفواتير والحركات لبداية سنة جديدة مع الحفاظ على بطاقات الأصناف والعملاء والموردين'
                        : 'Clear transactions for a new fiscal year while preserving items, customers, and suppliers.'}
                    </p>
                  </div>
                  <Button
                    variant="outline"
                    onClick={() => setShowDbMaintenanceModal(true)}
                    className="gap-2 w-fit border-amber-500/40 text-amber-700 dark:text-amber-300 hover:bg-amber-500/10"
                  >
                    <RefreshCw size={15} />
                    <span>{isRTL ? 'أدوات الصيانة والتنظيف' : 'Open Maintenance Tools'}</span>
                  </Button>
                </div>

                <div className="bg-card rounded-xl border border-destructive/30 p-5 flex flex-col justify-between gap-4">
                  <div>
                    <h4 className="text-base font-semibold text-destructive mb-1.5">{t('settings.resetToZero')}</h4>
                    <p className="text-xs text-muted-foreground leading-relaxed">{t('settings.resetToZeroDesc')}</p>
                  </div>
                  <Button variant="destructive" onClick={handleResetToZero} className="gap-2 w-fit">
                    <RotateCcw size={15} />
                    <span>{t('settings.resetToZero')}</span>
                  </Button>
                </div>
              </div>
            </section>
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
        <ModalShell
          open
          onClose={() => !savingUser && setShowUserModal(false)}
          preventClose={savingUser}
          size="sm"
          title={editingUser ? t('settings.editUser') : t('settings.addUser')}
          icon={<Users size={18} className="text-primary" />}
          footer={
            <div className="flex justify-end gap-2">
              <Button variant="outline" onClick={() => setShowUserModal(false)} disabled={savingUser}>
                {t('common.cancel')}
              </Button>
              <Button onClick={() => void handleSaveUser()} disabled={savingUser}>
                {savingUser ? (isRTL ? 'جارٍ الحفظ...' : 'Saving...') : t('common.save')}
              </Button>
            </div>
          }
        >
          <div className="space-y-3">
            <div><label className="block text-xs text-muted-foreground mb-1">{t('common.name')}</label><input value={userForm.name} onChange={e => setUserForm({ ...userForm, name: e.target.value })} className={inputClassName} /></div>
            <div>
              <label className="block text-xs text-muted-foreground mb-1">{t('common.email')}</label>
              <input value={userForm.email} onChange={e => setUserForm({ ...userForm, email: e.target.value })} disabled={!!editingUser} dir="ltr" className={`${inputClassName} disabled:opacity-60`} />
            </div>
            {!editingUser && (
              <div>
                <label className="block text-xs text-muted-foreground mb-1">{t('settings.password')}</label>
                <input type="password" value={userPassword} onChange={e => setUserPassword(e.target.value)} dir="ltr" className={inputClassName} />
              </div>
            )}
            <div>
              <label className="block text-xs text-muted-foreground mb-1">{t('common.role')}</label>
              {editingUser?.role === 'owner' ? (
                <div className="flex items-center gap-2 px-3 py-2 border border-border rounded-lg text-sm bg-surface-container-low text-muted-foreground">
                  <Lock size={14} /> {roleLabel('owner')}
                </div>
              ) : (
                <select value={userForm.role} onChange={e => setUserForm({ ...userForm, role: e.target.value as User['role'] })} className={inputClassName}>
                  {assignableRoles.map(r => (
                    <option key={r.id} value={r.id}>{isRTL ? r.nameAr : r.name}</option>
                  ))}
                </select>
              )}
            </div>
            {editingUser && (
              <label className="flex items-center gap-2 text-sm text-muted-foreground cursor-pointer">
                <input type="checkbox" checked={!!userForm.isActive} onChange={e => setUserForm({ ...userForm, isActive: e.target.checked })} />
                <span>{t('common.active')}</span>
              </label>
            )}
            {userError && <p className="text-xs text-destructive">{userError}</p>}
          </div>
        </ModalShell>
      )}

      {/* Role Modal */}
      {showRoleModal && (
        <ModalShell
          open
          onClose={() => setShowRoleModal(false)}
          size="2xl"
          title={editingRole ? t('settings.editRole') : t('settings.addRole')}
          icon={<Shield size={18} className="text-primary" />}
          footer={
            <div className="flex justify-end gap-2">
              <Button variant="outline" onClick={() => setShowRoleModal(false)}>
                {t('common.cancel')}
              </Button>
              <Button onClick={handleSaveRole}>
                {t('common.save')}
              </Button>
            </div>
          }
        >
          <div className="space-y-4">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div><label className="block text-xs text-muted-foreground mb-1">{t('settings.roleName')} EN</label><input value={roleForm.name} onChange={e => setRoleForm({ ...roleForm, name: e.target.value })} className={inputClassName} /></div>
              <div><label className="block text-xs text-muted-foreground mb-1">{t('settings.roleName')} AR</label><input value={roleForm.nameAr} onChange={e => setRoleForm({ ...roleForm, nameAr: e.target.value })} dir="rtl" className={inputClassName} /></div>
            </div>
            <div>
              <div className="flex items-center justify-between mb-2 gap-2">
                <label className="block text-xs font-medium text-muted-foreground">{t('settings.permissions')}</label>
                <Button
                  type="button"
                  size="sm"
                  onClick={handleSuggestPermissions}
                  disabled={suggesting}
                  className="h-7 px-3 text-xs bg-primary-container text-on-primary-container hover:brightness-110 gap-1.5"
                >
                  <Sparkles size={14} />
                  <span>{suggesting ? t('settings.suggesting') : t('settings.suggestPermissions')}</span>
                </Button>
              </div>
              <div className="border border-border rounded-xl overflow-x-auto">
                <table className="w-full text-sm">
                  <thead>
                    <tr className="bg-surface-container-low border-b border-border">
                      <th className="px-3 py-2 text-xs font-semibold text-muted-foreground text-start">{t('settings.module')}</th>
                      {PERMISSION_ACTIONS.map(a => (
                        <th key={a} className="px-3 py-2 text-xs font-semibold text-muted-foreground text-center">{actionLabel(a)}</th>
                      ))}
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-border">
                    {PERMISSION_MODULES.map(m => (
                      <tr key={m} className="hover:bg-surface-container-low">
                        <td className="px-3 py-2 font-medium text-foreground text-start">{moduleLabel(m)}</td>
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
          </div>
        </ModalShell>
      )}

      {/* Import Modal */}
      {showImportModal && (
        <ModalShell
          open
          onClose={() => {
            if (restoringBackup) return;
            setShowImportModal(false);
            setRestoreConfirmed(false);
          }}
          preventClose={restoringBackup}
          size="lg"
          title={t('settings.restoreData')}
          icon={<Upload size={18} className="text-primary" />}
          footer={
            <div className="flex justify-end gap-2">
              <Button
                variant="outline"
                disabled={restoringBackup}
                onClick={() => {
                  setShowImportModal(false);
                  setRestoreConfirmed(false);
                }}
              >
                {t('common.cancel')}
              </Button>
              <Button
                variant="destructive"
                onClick={() => void handleImport()}
                disabled={!restorePreview || !restoreConfirmed || restoringBackup}
              >
                {restoringBackup ? (isRTL ? 'جارٍ الاستعادة...' : 'Restoring...') : t('settings.restoreData')}
              </Button>
            </div>
          }
        >
          <div className="space-y-4">
            <div className="rounded-xl bg-destructive/10 border border-destructive/30 p-3 text-xs text-destructive space-y-1">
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
                className="w-full text-sm text-muted-foreground file:me-3 file:px-3 file:py-1.5 file:rounded-lg file:border-0 file:text-sm file:font-medium file:bg-primary file:text-primary-foreground hover:file:bg-primary/90 cursor-pointer"
              />
            </div>
            <div>
              <label className="block text-xs text-muted-foreground mb-1">{t('settings.pasteBackup')}</label>
              <textarea
                value={importText}
                onChange={e => {
                  setRestoreConfirmed(false);
                  setImportText(e.target.value);
                }}
                className="w-full h-32 px-3 py-2 border border-border rounded-lg bg-card text-foreground focus:outline-none focus:ring-2 focus:ring-primary/30 font-mono text-xs"
              />
            </div>
            {importText.trim() && (restorePreview ? (
              <div role="status" className="rounded-lg bg-surface-container-low border border-border/70 p-3 text-sm space-y-1">
                <strong>{isRTL ? 'معاينة قبل التحقق النهائي' : 'Preview before validation'} · {restorePreview.name}</strong>
                <p>{isRTL ? 'الأصناف' : 'Items'} {restorePreview.items} · {isRTL ? 'فواتير البيع' : 'Sales'} {restorePreview.sales} · {isRTL ? 'فواتير الشراء' : 'Purchases'} {restorePreview.purchases}</p>
              </div>
            ) : <p role="alert" className="text-sm text-destructive">{isRTL ? 'الملف تالف أو غير مكتمل. اختر نسخة كاملة للمتجر.' : 'Invalid or partial file. Choose a full store backup.'}</p>)}
            <label className="flex items-center gap-2 p-2.5 rounded-lg border border-border bg-surface-container-low text-xs text-foreground cursor-pointer">
              <input
                type="checkbox"
                disabled={!restorePreview || restoringBackup}
                checked={restoreConfirmed}
                onChange={e => setRestoreConfirmed(e.target.checked)}
              />
              <span>
                {isRTL
                  ? 'أدرك أن هذا الإجراء سيستبدل جميع بيانات الشركة الحالية بالنسخة المختارة.'
                  : 'I understand this will overwrite all current company data with the selected backup.'}
              </span>
            </label>
          </div>
        </ModalShell>
      )}

      {/* Reset to Zero Confirmation Modal */}
      {showResetToZeroModal && (
        <ModalShell
          open
          onClose={() => !resettingToZero && setShowResetToZeroModal(false)}
          preventClose={resettingToZero}
          size="md"
          title={t('settings.resetToZero')}
          icon={<RotateCcw size={18} className="text-destructive" />}
          footer={
            <div className="flex justify-end gap-2">
              <Button
                type="button"
                variant="outline"
                disabled={resettingToZero}
                onClick={() => setShowResetToZeroModal(false)}
              >
                {t('common.cancel')}
              </Button>
              <Button
                type="button"
                variant="destructive"
                disabled={resettingToZero}
                onClick={() => void confirmResetToZero()}
                className="gap-2"
              >
                <RotateCcw size={15} className={resettingToZero ? 'animate-spin' : ''} />
                <span>{resettingToZero ? (isRTL ? 'جاري التصفير...' : 'Resetting...') : t('settings.resetToZero')}</span>
              </Button>
            </div>
          }
        >
          <div className="space-y-4">
            <p className="text-sm text-foreground leading-relaxed">
              {t('settings.resetToZeroConfirm')}
            </p>
            <div className="rounded-xl bg-destructive/10 border border-destructive/30 p-3 text-xs text-destructive space-y-1">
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
            <label className="flex items-center gap-2.5 p-3 rounded-xl border border-border bg-surface-container-low text-xs text-foreground cursor-pointer">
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
          </div>
        </ModalShell>
      )}

      {/* Modals */}
      <SectorProfileModal isOpen={showSectorModal} onClose={() => setShowSectorModal(false)} />
      <DatabaseMaintenanceModal isOpen={showDbMaintenanceModal} onClose={() => setShowDbMaintenanceModal(false)} />
      <CashAuditModal isOpen={showCashAuditModal} onClose={() => setShowCashAuditModal(false)} />
    </div>
  );
}
