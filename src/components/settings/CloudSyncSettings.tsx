import { displayLocale } from '@/lib/displayLocale';
import { useTranslation } from 'react-i18next';
import { Cloud, CheckCircle2, RefreshCw } from 'lucide-react';
import { useSync } from '@/context/SyncContext';
import { Button } from '@/components/ui/button';
import { StatusBadge } from '@/components/ui/StatusBadge';

export function CloudSyncSettings() {
  const { i18n } = useTranslation();
  const isRTL = i18n.language === 'ar';
  const { config, updateConfig, syncNow, isSyncing, lastSyncTime } = useSync();

  const inputClassName =
    'w-full px-3 py-2 border border-border rounded-lg text-sm bg-card text-foreground placeholder:text-muted-foreground focus:outline-none focus:ring-2 focus:ring-primary/30';

  return (
    <div className="space-y-4 max-w-2xl">
      <div>
        <h3 className="text-lg font-semibold text-foreground flex items-center gap-2">
          <Cloud size={20} className="text-primary" />
          <span>{isRTL ? 'المزامنة السحابية المجانية (Hybrid Cloud)' : 'Free Cloud Sync (Hybrid Cloud)'}</span>
        </h3>
        <p className="text-sm text-muted-foreground mt-1">
          {isRTL
            ? 'اربط نظامك بـ GitHub Gist للحصول على مزامنة سحابية مجانية تماماً كخدمات الـ SaaS بدون أي اشتراكات!'
            : 'Connect your system to GitHub Gist for totally free cloud sync like SaaS without any subscriptions!'}
        </p>
      </div>

      <div className="bg-card rounded-xl border border-border p-5 space-y-4">
        <div>
          <label className="block text-xs font-medium text-muted-foreground mb-1">
            {isRTL ? 'مزود الخدمة السحابية' : 'Cloud Provider'}
          </label>
          <select
            value={config.provider}
            onChange={(e) => updateConfig({ provider: e.target.value as 'none' | 'github_gist' })}
            className={inputClassName}
          >
            <option value="none">{isRTL ? 'معطل (تخزين محلي فقط)' : 'Disabled (Local only)'}</option>
            <option value="github_gist">GitHub Gist (Free)</option>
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
                {isRTL ? 'مزامنة تلقائية (كل 5 دقائق)' : 'Auto sync (every 5 mins)'}
              </label>
            </div>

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
                  <StatusBadge tone="neutral" label={isRTL ? 'لم تتم أي مزامنة بعد' : 'No syncs yet'} />
                )}
              </div>
              <Button
                onClick={() => syncNow()}
                disabled={isSyncing || !config.githubToken || !config.gistId}
                className="gap-2"
              >
                <RefreshCw size={15} className={isSyncing ? 'animate-spin' : ''} />
                <span>{isRTL ? 'زامن الآن' : 'Sync Now'}</span>
              </Button>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
