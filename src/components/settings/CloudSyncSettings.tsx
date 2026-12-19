import { useEffect, useState } from 'react';
import { displayLocale } from '@/lib/displayLocale';
import { useTranslation } from 'react-i18next';
import { Cloud, CheckCircle2, RefreshCw, AlertTriangle, Database } from 'lucide-react';
import { toast } from 'sonner';
import { useSync } from '@/context/SyncContext';
import { useAuth } from '@/context/AuthContext';
import {
  getKnownRemoteVersion,
  getSyncStatus,
  pullLatestFromCloud,
  type SyncStatus,
} from '@/db/fileStore';
import { Button } from '@/components/ui/button';
import { StatusBadge } from '@/components/ui/StatusBadge';

export function CloudSyncSettings() {
  const { i18n } = useTranslation();
  const isRTL = i18n.language === 'ar';
  const { user } = useAuth();
  const { config, updateConfig, syncNow, isSyncing, lastSyncTime, conflict, resolveConflict } = useSync();

  const [teamSyncStatus, setTeamSyncStatus] = useState<SyncStatus>(() => getSyncStatus());
  const [cloudVersion, setCloudVersion] = useState<number | null>(() => getKnownRemoteVersion());
  const [pullingTeam, setPullingTeam] = useState(false);

  useEffect(() => {
    const updateStatus = () => {
      setTeamSyncStatus(getSyncStatus());
      setCloudVersion(getKnownRemoteVersion());
    };
    updateStatus();
    window.addEventListener('sync-status', updateStatus);
    window.addEventListener('remote-state-updated', updateStatus);
    window.addEventListener('online', updateStatus);
    window.addEventListener('offline', updateStatus);
    return () => {
      window.removeEventListener('sync-status', updateStatus);
      window.removeEventListener('remote-state-updated', updateStatus);
      window.removeEventListener('online', updateStatus);
      window.removeEventListener('offline', updateStatus);
    };
  }, [user?.teamId]);

  const handleTeamSyncNow = async () => {
    if (!user?.teamId || pullingTeam) return;
    setPullingTeam(true);
    try {
      const result = await pullLatestFromCloud(user.teamId);
      setTeamSyncStatus(getSyncStatus());
      setCloudVersion(getKnownRemoteVersion());
      if (result.status === 'updated') {
        toast.success(isRTL ? 'تم تحديث بيانات الفريق من السحابة بنجاح.' : 'Team data updated from cloud.');
      } else if (result.status === 'up_to_date') {
        toast.info(isRTL ? 'بيانات الفريق محدثة بالفعل مع السحابة.' : 'Team data is already up to date.');
      } else if (result.status === 'conflict') {
        toast.warning(isRTL ? 'يوجد تعارض مزامنة — استخدم شارة المزامنة في الشريط العلوي للمراجعة.' : 'Sync conflict detected — open the Sync badge in the top bar to review.');
      } else {
        toast.error(isRTL ? 'تعذّر الاتصال بالسحابة حالياً.' : 'Could not reach team cloud sync right now.');
      }
    } finally {
      setPullingTeam(false);
    }
  };

  const hasTeamCloud = Boolean(user?.teamId);
  const teamBadgeTone = !hasTeamCloud
    ? 'neutral'
    : teamSyncStatus === 'success'
      ? 'success'
      : teamSyncStatus === 'conflict'
        ? 'warning'
        : teamSyncStatus === 'error'
          ? 'error'
          : 'neutral';

  const teamBadgeLabel = !hasTeamCloud
    ? (isRTL ? 'تخزين محلي فقط (بدون حساب فريق)' : 'Local only (No team cloud account)')
    : teamSyncStatus === 'syncing'
      ? (isRTL ? 'جاري المزامنة...' : 'Syncing...')
      : teamSyncStatus === 'success'
        ? (isRTL ? 'متزامن ومفعّل (سحابة الفريق)' : 'Active & Synced (Team Cloud)')
        : teamSyncStatus === 'conflict'
          ? (isRTL ? 'تعارض مزامنة — يحتاج مراجعة' : 'Sync Conflict — Review needed')
          : teamSyncStatus === 'error'
            ? (isRTL ? 'خطأ مؤقت في المزامنة' : 'Temporary Sync Error')
            : (isRTL ? 'غير متصل (سيتم الرفع عند عودة الإنترنت)' : 'Offline (Will sync on reconnect)');

  const inputClassName =
    'w-full px-3 py-2 border border-border rounded-lg text-sm bg-card text-foreground placeholder:text-muted-foreground focus:outline-none focus:ring-2 focus:ring-primary/30';

  return (
    <div className="space-y-6 max-w-2xl">
      {/* Primary Team Cloud Sync (Supabase) */}
      <div className="space-y-3">
        <div>
          <h3 className="text-lg font-semibold text-foreground flex items-center gap-2">
            <Database size={20} className="text-primary" />
            <span>{isRTL ? 'المزامنة السحابية الأساسية للفريق (Supabase)' : 'Active Team Cloud Sync (Supabase)'}</span>
          </h3>
          <p className="text-sm text-muted-foreground mt-1">
            {isRTL
              ? 'المزامنة الفورية الأساسية بين جميع أجهزة الفريق وصلاحيات المستخدمين تعمل تلقائياً عند تسجيل الدخول بحساب الفريق.'
              : 'Primary real-time synchronization across all team devices runs automatically when signed in to a team account.'}
          </p>
        </div>

        <div className="bg-card rounded-xl border border-border p-5 flex items-center justify-between flex-wrap gap-3">
          <div className="space-y-1.5">
            <div className="flex items-center gap-2 flex-wrap">
              <StatusBadge
                tone={teamBadgeTone}
                icon={teamSyncStatus === 'success' && hasTeamCloud ? <CheckCircle2 size={12} /> : teamSyncStatus === 'conflict' ? <AlertTriangle size={12} /> : undefined}
                label={teamBadgeLabel}
              />
              {hasTeamCloud && cloudVersion !== null && (
                <span className="text-xs font-mono text-muted-foreground" dir="ltr">
                  {`v${cloudVersion}`}
                </span>
              )}
            </div>
            <p className="text-xs text-muted-foreground">
              {hasTeamCloud
                ? (isRTL
                    ? 'البيانات تُحفظ محلياً وتُزامن تلقائياً مع قاعدة بيانات الفريق السحابية.'
                    : 'Data is saved locally and automatically synchronized with your team cloud database.')
                : (isRTL
                    ? 'أنت تعمل حالياً بوضع محلي بدون فريق سحابي.'
                    : 'You are currently running in standalone local mode without a team cloud account.')}
            </p>
          </div>
          {hasTeamCloud && (
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => void handleTeamSyncNow()}
              disabled={pullingTeam}
              className="gap-2"
            >
              <RefreshCw size={14} className={pullingTeam ? 'animate-spin' : ''} />
              <span>{isRTL ? 'مزامنة الآن' : 'Sync Now'}</span>
            </Button>
          )}
        </div>
      </div>

      {/* Optional External Backup Sync (GitHub Gist) */}
      <div className="space-y-3">
        <div>
          <h3 className="text-base font-semibold text-foreground flex items-center gap-2">
            <Cloud size={18} className="text-muted-foreground" />
            <span>{isRTL ? 'نسخ احتياطي سحابي إضافي عبر GitHub Gist (اختياري)' : 'Optional GitHub Gist Backup Sync'}</span>
          </h3>
          <p className="text-sm text-muted-foreground mt-1">
            {isRTL
              ? 'خيار ثانوي اختياري لحفظ نسخة إضافية على حساب GitHub الخاص بك — تعطيله لا يؤثر على المزامنة السحابية الأساسية للفريق أعلاه.'
              : 'Optional secondary backup to your own GitHub Gist — leaving this off does not affect Active Team Cloud Sync above.'}
          </p>
        </div>

        <div className="bg-card rounded-xl border border-border p-5 space-y-4">
          <div>
            <label className="block text-xs font-medium text-muted-foreground mb-1">
              {isRTL ? 'مزود النسخ السحابي الإضافي (اختياري)' : 'Optional External Backup Provider'}
            </label>
            <select
              value={config.provider}
              onChange={(e) => updateConfig({ provider: e.target.value as 'none' | 'github_gist' })}
              className={inputClassName}
            >
              <option value="none">
                {isRTL
                  ? 'معطل (النسخ الإضافي عبر Gist متوقف — المزامنة الأساسية غير متأثرة)'
                  : 'Disabled (Optional Gist backup off)'}
              </option>
              <option value="github_gist">GitHub Gist (Optional Secondary Backup)</option>
            </select>
          </div>

          {config.provider === 'github_gist' && (
            <>
              <div>
                <label className="block text-xs font-medium text-muted-foreground mb-1">
                  GitHub Personal Access Token (PAT)
                </label>
                <input
                  type="password"
                  value={config.githubToken || ''}
                  onChange={(e) => updateConfig({ githubToken: e.target.value })}
                  placeholder="ghp_xxxxxxxxxxxx"
                  dir="ltr"
                  className={`${inputClassName} font-mono`}
                />
                <p className="text-xs text-muted-foreground mt-1">
                  {isRTL ? 'قم بإنشاء Token من حسابك في GitHub مع صلاحية (gist).' : 'Create a token from your GitHub account with (gist) scope.'}
                </p>
              </div>

              <div>
                <label className="block text-xs font-medium text-muted-foreground mb-1">
                  Gist ID
                </label>
                <input
                  type="text"
                  value={config.gistId || ''}
                  onChange={(e) => updateConfig({ gistId: e.target.value })}
                  placeholder="e.g. 1a2b3c4d5e..."
                  dir="ltr"
                  className={`${inputClassName} font-mono`}
                />
                <p className="text-xs text-muted-foreground mt-1">
                  {isRTL ? 'قم بإنشاء Gist سري يحتوي على ملف fatora_data.json والصق الـ ID هنا.' : 'Create a secret Gist with a fatora_data.json file and paste the ID here.'}
                </p>
              </div>

              <div className="flex items-center gap-3 p-3 bg-surface-container-low border border-border/70 rounded-xl">
                <input
                  type="checkbox"
                  id="autoSync"
                  checked={config.autoSync}
                  onChange={(e) => updateConfig({ autoSync: e.target.checked })}
                  className="w-4 h-4 rounded border-border accent-primary"
                />
                <label htmlFor="autoSync" className="text-sm font-medium text-foreground cursor-pointer">
                  {isRTL ? 'مزامنة تلقائية للنسخ الإضافي (كل 5 دقائق)' : 'Auto backup sync (every 5 mins)'}
                </label>
              </div>

              {conflict && (
                <div className="rounded-xl border border-amber-600/35 bg-amber-500/10 p-3.5 space-y-2.5 text-xs">
                  <p className="font-semibold text-amber-900 dark:text-amber-200">
                    {isRTL
                      ? `تعارض في نسخة GitHub Gist (الإصدار السحابي v${conflict.remoteVersion}). اختر طريقة الحل:`
                      : `GitHub Gist backup conflict (remote v${conflict.remoteVersion}). Choose how to resolve:`}
                  </p>
                  <div className="flex flex-wrap gap-2">
                    <Button type="button" size="sm" variant="outline" disabled={isSyncing} onClick={() => void resolveConflict('accept_remote')}>
                      {isRTL ? 'اعتماد نسخة Gist' : 'Accept Gist Copy'}
                    </Button>
                    <Button type="button" size="sm" disabled={isSyncing} onClick={() => void resolveConflict('keep_local')}>
                      {isRTL ? 'رفع نسخة هذا الجهاز' : 'Push Device Copy'}
                    </Button>
                  </div>
                </div>
              )}

              <div className="pt-4 border-t border-border flex items-center justify-between flex-wrap gap-3">
                <div className="text-xs text-muted-foreground flex items-center gap-2">
                  {lastSyncTime ? (
                    <>
                      <StatusBadge
                        tone="success"
                        icon={<CheckCircle2 size={12} />}
                        label={isRTL ? 'تمت المزامنة' : 'Synced'}
                      />
                      <bdi dir="ltr" className="bidi-isolate font-mono">
                        {new Date(lastSyncTime).toLocaleString(displayLocale(isRTL))}
                      </bdi>
                    </>
                  ) : (
                    <StatusBadge tone="neutral" label={isRTL ? 'لم تتم أي مزامنة بعد' : 'No backup syncs yet'} />
                  )}
                </div>
                <Button
                  onClick={() => syncNow()}
                  disabled={isSyncing || !config.githubToken || !config.gistId}
                  className="gap-2"
                >
                  <RefreshCw size={15} className={isSyncing ? 'animate-spin' : ''} />
                  <span>{isRTL ? 'نسخ احتياطي الآن' : 'Backup Now'}</span>
                </Button>
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
