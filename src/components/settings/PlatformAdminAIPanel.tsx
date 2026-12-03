import { useCallback, useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { toast } from 'sonner';
import {
  ArrowDown,
  ArrowUp,
  CheckCircle2,
  ExternalLink,
  Eye,
  EyeOff,
  KeyRound,
  Loader2,
  Save,
  Sparkles,
  Trash2,
  Zap,
} from 'lucide-react';
import {
  AI_PROVIDER_CATALOG,
  adminGetAIGatewayConfig,
  adminSaveAIGatewayConfig,
  adminSetAIProviderSecret,
  adminTestAIProvider,
  type AIGatewayAdminConfig,
  type AIGatewayProviderConfigItem,
  type AIProviderId,
} from '@/services/ai/providers';

export function PlatformAdminAIPanel() {
  const { t, i18n } = useTranslation();
  const isRTL = i18n.language === 'ar';

  const [loading, setLoading] = useState(true);
  const [savingConfig, setSavingConfig] = useState(false);
  const [config, setConfig] = useState<AIGatewayAdminConfig | null>(null);

  const [activeProvider, setActiveProvider] = useState('auto');
  const [activeModel, setActiveModel] = useState('auto');
  const [visionProvider, setVisionProvider] = useState('auto');
  const [fallbackOrder, setFallbackOrder] = useState<AIProviderId[]>(
    AI_PROVIDER_CATALOG.map((p) => p.id),
  );
  const [providerConfigs, setProviderConfigs] = useState<
    Partial<Record<AIProviderId, AIGatewayProviderConfigItem>>
  >({});
  const [maxPerHour, setMaxPerHour] = useState(40);
  const [maxPerDay, setMaxPerDay] = useState(200);

  const [draftKeys, setDraftKeys] = useState<Partial<Record<AIProviderId, string>>>({});
  const [showKeys, setShowKeys] = useState<Partial<Record<AIProviderId, boolean>>>({});
  const [busyProvider, setBusyProvider] = useState<string | null>(null);

  const loadConfig = useCallback(async () => {
    setLoading(true);
    try {
      const loaded = await adminGetAIGatewayConfig();
      if (!loaded) return;
      setConfig(loaded);
      setActiveProvider(loaded.activeProvider || 'auto');
      setActiveModel(loaded.activeModel || 'auto');
      setVisionProvider(loaded.visionProvider || 'auto');
      const knownIds = new Set(AI_PROVIDER_CATALOG.map((p) => p.id));
      const cleanOrder = (loaded.fallbackOrder || []).filter((id): id is AIProviderId =>
        knownIds.has(id),
      );
      const missing = AI_PROVIDER_CATALOG.map((p) => p.id).filter((id) => !cleanOrder.includes(id));
      setFallbackOrder([...cleanOrder, ...missing]);
      setProviderConfigs(loaded.providerConfigs || {});
      setMaxPerHour(loaded.maxRequestsPerHour || 40);
      setMaxPerDay(loaded.maxRequestsPerDay || 200);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadConfig();
  }, [loadConfig]);

  const activeProviderEntry = useMemo(
    () => AI_PROVIDER_CATALOG.find((p) => p.id === activeProvider) || null,
    [activeProvider],
  );

  const updateProviderField = (
    pid: AIProviderId,
    patch: Partial<AIGatewayProviderConfigItem>,
  ) => {
    setProviderConfigs((prev) => ({
      ...prev,
      [pid]: { ...(prev[pid] || {}), ...patch },
    }));
  };

  const movePriority = (pid: AIProviderId, delta: -1 | 1) => {
    setFallbackOrder((prev) => {
      const idx = prev.indexOf(pid);
      const nextIdx = idx + delta;
      if (idx === -1 || nextIdx < 0 || nextIdx >= prev.length) return prev;
      const copy = [...prev];
      const [item] = copy.splice(idx, 1);
      copy.splice(nextIdx, 0, item);
      return copy;
    });
  };

  const handleSaveGlobalConfig = async () => {
    setSavingConfig(true);
    try {
      const saved = await adminSaveAIGatewayConfig({
        activeProvider,
        activeModel,
        visionProvider,
        fallbackOrder,
        providerConfigs,
        maxRequestsPerHour: maxPerHour,
        maxRequestsPerDay: maxPerDay,
      });
      if (saved) setConfig(saved);
      toast.success(t('settings.aiConfigSaved'));
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed to save AI config');
    } finally {
      setSavingConfig(false);
    }
  };

  const handleSaveKey = async (pid: AIProviderId) => {
    const val = (draftKeys[pid] || '').trim();
    if (!val) return;
    setBusyProvider(`key:${pid}`);
    try {
      await adminSetAIProviderSecret(pid, val);
      setDraftKeys((prev) => ({ ...prev, [pid]: '' }));
      await loadConfig();
      toast.success(t('settings.aiKeySaved'));
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed to save key');
    } finally {
      setBusyProvider(null);
    }
  };

  const handleClearKey = async (pid: AIProviderId) => {
    setBusyProvider(`key:${pid}`);
    try {
      await adminSetAIProviderSecret(pid, '');
      await loadConfig();
      toast.success(t('settings.aiKeyCleared'));
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed to clear key');
    } finally {
      setBusyProvider(null);
    }
  };

  const handleTestProvider = async (pid: AIProviderId) => {
    setBusyProvider(`test:${pid}`);
    try {
      const entry = AI_PROVIDER_CATALOG.find((p) => p.id === pid);
      const model = providerConfigs[pid]?.model || entry?.defaultModel;
      const res = await adminTestAIProvider(pid, model);
      if (res.ok) {
        toast.success(`${t('settings.aiTestSuccess')} (${entry?.name || pid} — ${res.model || model})`);
      } else {
        toast.error(`${t('settings.aiTestFailed')}: ${res.error || 'error'}`);
      }
    } finally {
      setBusyProvider(null);
    }
  };

  if (loading) {
    return (
      <div className="bg-card rounded-xl border border-border p-8 flex items-center justify-center gap-2 text-sm text-muted-foreground">
        <Loader2 size={18} className="animate-spin text-primary" />
        <span>{isRTL ? 'جارٍ تحميل إعدادات بوابة الذكاء الاصطناعي...' : 'Loading AI gateway settings...'}</span>
      </div>
    );
  }

  return (
    <div className="space-y-6 max-w-5xl">
      {/* Global Routing & Quotas */}
      <div className="bg-card rounded-xl border border-border p-6 space-y-5">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h3 className="text-lg font-semibold text-foreground flex items-center gap-2">
              <Sparkles size={18} className="text-primary" />
              <span>{t('settings.aiAdminTitle')}</span>
            </h3>
            <p className="text-sm text-muted-foreground mt-1">{t('settings.aiDesc')}</p>
            <p className="text-xs text-amber-600 dark:text-amber-400 mt-1">{t('settings.aiAdminOnlyHint')}</p>
          </div>
          <button
            type="button"
            onClick={() => void handleSaveGlobalConfig()}
            disabled={savingConfig}
            className="flex items-center gap-2 px-4 py-2 bg-primary text-primary-foreground rounded-lg text-sm font-medium hover:bg-primary/90 disabled:opacity-50"
          >
            {savingConfig ? <Loader2 size={16} className="animate-spin" /> : <Save size={16} />}
            <span>{t('settings.aiSaveConfig')}</span>
          </button>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
          <div>
            <label className="block text-xs font-medium text-muted-foreground mb-1">
              {t('settings.aiProvider')}
            </label>
            <select
              value={activeProvider}
              onChange={(e) => {
                setActiveProvider(e.target.value);
                setActiveModel('auto');
              }}
              className="w-full px-3 py-2 border border-border rounded-lg text-sm bg-card text-foreground"
            >
              <option value="auto">{t('settings.aiAutoRoute')}</option>
              {AI_PROVIDER_CATALOG.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label className="block text-xs font-medium text-muted-foreground mb-1">
              {t('settings.aiModel')}
            </label>
            {activeProvider === 'auto' ? (
              <input
                type="text"
                value="auto"
                disabled
                className="w-full px-3 py-2 border border-border rounded-lg text-sm bg-muted/50 text-muted-foreground font-mono"
              />
            ) : (
              <div className="flex gap-2">
                <select
                  value={activeModel}
                  onChange={(e) => setActiveModel(e.target.value)}
                  className="w-full px-3 py-2 border border-border rounded-lg text-sm bg-card text-foreground font-mono"
                >
                  <option value="auto">auto ({activeProviderEntry?.defaultModel})</option>
                  {(activeProviderEntry?.models || []).map((m) => (
                    <option key={m} value={m}>
                      {m}
                    </option>
                  ))}
                </select>
              </div>
            )}
          </div>

          <div>
            <label className="block text-xs font-medium text-muted-foreground mb-1">
              {t('settings.aiVisionProvider')}
            </label>
            <select
              value={visionProvider}
              onChange={(e) => setVisionProvider(e.target.value)}
              className="w-full px-3 py-2 border border-border rounded-lg text-sm bg-card text-foreground"
            >
              <option value="auto">{t('settings.aiAutoRoute')}</option>
              {AI_PROVIDER_CATALOG.filter((p) => p.supportsVision).map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <div>
            <label className="block text-xs font-medium text-muted-foreground mb-1">
              {isRTL ? 'حد الطلبات لكل مستخدم / ساعة' : 'Max requests / user / hour'}
            </label>
            <input
              type="number"
              min={1}
              max={5000}
              value={maxPerHour}
              onChange={(e) => setMaxPerHour(Number(e.target.value) || 40)}
              dir="ltr"
              className="w-full px-3 py-2 border border-border rounded-lg text-sm bg-card text-foreground font-mono"
            />
          </div>
          <div>
            <label className="block text-xs font-medium text-muted-foreground mb-1">
              {isRTL ? 'حد الطلبات لكل مستخدم / يوم' : 'Max requests / user / day'}
            </label>
            <input
              type="number"
              min={1}
              max={50000}
              value={maxPerDay}
              onChange={(e) => setMaxPerDay(Number(e.target.value) || 200)}
              dir="ltr"
              className="w-full px-3 py-2 border border-border rounded-lg text-sm bg-card text-foreground font-mono"
            />
          </div>
        </div>
      </div>

      {/* Multi-Provider Cards in Fallback Order */}
      <div className="space-y-3">
        {fallbackOrder.map((pid, idx) => {
          const entry = AI_PROVIDER_CATALOG.find((p) => p.id === pid);
          if (!entry) return null;
          const pconf = providerConfigs[pid] || {};
          const enabled = pconf.enabled !== false;
          const secretInfo = config?.secrets?.[pid];
          const hasKey = Boolean(secretInfo?.hasKey);
          const draft = draftKeys[pid] || '';
          const visible = Boolean(showKeys[pid]);

          return (
            <div
              key={pid}
              className={`bg-card rounded-xl border p-4 space-y-3 ${
                enabled ? 'border-border' : 'border-border/60 opacity-75'
              }`}
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-xs font-mono px-2 py-0.5 rounded bg-muted text-muted-foreground">
                    #{idx + 1}
                  </span>
                  <input
                    type="checkbox"
                    checked={enabled}
                    onChange={(e) => updateProviderField(pid, { enabled: e.target.checked })}
                    aria-label={entry.name}
                  />
                  <h4 className="text-sm font-bold text-foreground">{entry.name}</h4>
                  <span className="text-[11px] px-2 py-0.5 rounded-full bg-primary/10 text-primary">
                    {isRTL ? entry.tierLabelAr : entry.tierLabel}
                  </span>
                  {entry.supportsVision && (
                    <span className="text-[11px] px-2 py-0.5 rounded-full bg-violet-500/10 text-violet-600 dark:text-violet-400">
                      Vision
                    </span>
                  )}
                  {hasKey ? (
                    <span className="inline-flex items-center gap-1 text-[11px] px-2 py-0.5 rounded-full bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 font-mono">
                      <CheckCircle2 size={12} /> {secretInfo?.maskedHint || '••••'}
                    </span>
                  ) : (
                    <span className="text-[11px] px-2 py-0.5 rounded-full bg-muted text-muted-foreground">
                      {isRTL ? 'بدون مفتاح' : 'No key'}
                    </span>
                  )}
                </div>

                <div className="flex items-center gap-1">
                  {entry.keyUrl && (
                    <a
                      href={entry.keyUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="px-2 py-1 rounded border border-border text-xs hover:bg-accent inline-flex items-center gap-1"
                    >
                      <ExternalLink size={12} />
                      <span>{isRTL ? 'الحصول على مفتاح' : 'Get Key'}</span>
                    </a>
                  )}
                  <button
                    type="button"
                    onClick={() => movePriority(pid, -1)}
                    disabled={idx === 0}
                    className="p-1.5 rounded border border-border hover:bg-accent disabled:opacity-40"
                    title={isRTL ? 'رفع الأولوية' : 'Move up'}
                  >
                    <ArrowUp size={13} />
                  </button>
                  <button
                    type="button"
                    onClick={() => movePriority(pid, 1)}
                    disabled={idx === fallbackOrder.length - 1}
                    className="p-1.5 rounded border border-border hover:bg-accent disabled:opacity-40"
                    title={isRTL ? 'خفض الأولوية' : 'Move down'}
                  >
                    <ArrowDown size={13} />
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleTestProvider(pid)}
                    disabled={!hasKey || busyProvider === `test:${pid}`}
                    className="px-2.5 py-1 rounded bg-secondary text-secondary-foreground text-xs font-medium hover:bg-secondary/80 disabled:opacity-40 inline-flex items-center gap-1"
                  >
                    {busyProvider === `test:${pid}` ? (
                      <Loader2 size={12} className="animate-spin" />
                    ) : (
                      <Zap size={12} />
                    )}
                    <span>{isRTL ? 'اختبار' : 'Test'}</span>
                  </button>
                </div>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                <div>
                  <label className="block text-[11px] text-muted-foreground mb-1">
                    {isRTL ? 'النموذج الافتراضي لهذا المزود' : 'Default model'}
                  </label>
                  <input
                    list={`models-${pid}`}
                    value={pconf.model ?? entry.defaultModel}
                    onChange={(e) => updateProviderField(pid, { model: e.target.value })}
                    dir="ltr"
                    className="w-full px-3 py-1.5 border border-border rounded-lg text-xs font-mono bg-card text-foreground"
                  />
                  <datalist id={`models-${pid}`}>
                    {entry.models.map((m) => (
                      <option key={m} value={m} />
                    ))}
                  </datalist>
                </div>

                <div>
                  <label className="block text-[11px] text-muted-foreground mb-1">
                    {isRTL ? 'مفتاح API (محفوظ مشفّرًا على الخادم)' : 'API Key (stored server-side only)'}
                  </label>
                  <div className="flex gap-1.5">
                    <div className="relative flex-1">
                      <input
                        type={visible ? 'text' : 'password'}
                        value={draft}
                        onChange={(e) => setDraftKeys((prev) => ({ ...prev, [pid]: e.target.value }))}
                        placeholder={hasKey ? (secretInfo?.maskedHint || '••••••••') : 'Paste API key...'}
                        dir="ltr"
                        className="w-full px-3 py-1.5 border border-border rounded-lg text-xs font-mono bg-card text-foreground"
                      />
                    </div>
                    <button
                      type="button"
                      onClick={() => setShowKeys((prev) => ({ ...prev, [pid]: !visible }))}
                      className="p-1.5 border border-border rounded-lg hover:bg-accent text-muted-foreground"
                    >
                      {visible ? <EyeOff size={14} /> : <Eye size={14} />}
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleSaveKey(pid)}
                      disabled={!draft.trim() || busyProvider === `key:${pid}`}
                      className="px-2.5 py-1.5 rounded-lg bg-primary text-primary-foreground text-xs font-medium hover:bg-primary/90 disabled:opacity-40 inline-flex items-center gap-1"
                    >
                      <KeyRound size={12} />
                      <span>{isRTL ? 'حفظ' : 'Save'}</span>
                    </button>
                    {hasKey && (
                      <button
                        type="button"
                        onClick={() => void handleClearKey(pid)}
                        disabled={busyProvider === `key:${pid}`}
                        className="p-1.5 rounded-lg border border-border text-destructive hover:bg-destructive/10 disabled:opacity-40"
                        title={isRTL ? 'حذف المفتاح' : 'Remove key'}
                      >
                        <Trash2 size={14} />
                      </button>
                    )}
                  </div>
                </div>
              </div>

              {entry.requiresAccountId && (
                <div>
                  <label className="block text-[11px] text-muted-foreground mb-1">
                    Cloudflare Account ID
                  </label>
                  <input
                    type="text"
                    value={pconf.accountId || ''}
                    onChange={(e) => updateProviderField(pid, { accountId: e.target.value })}
                    dir="ltr"
                    placeholder="e.g. 1a2b3c4d5e6f..."
                    className="w-full px-3 py-1.5 border border-border rounded-lg text-xs font-mono bg-card text-foreground"
                  />
                </div>
              )}

              {entry.requiresCustomBaseUrl && (
                <div>
                  <label className="block text-[11px] text-muted-foreground mb-1">
                    HTTPS Chat Completions Endpoint URL
                  </label>
                  <input
                    type="url"
                    value={pconf.customBaseUrl || ''}
                    onChange={(e) => updateProviderField(pid, { customBaseUrl: e.target.value })}
                    dir="ltr"
                    placeholder="https://api.example.com/v1/chat/completions"
                    className="w-full px-3 py-1.5 border border-border rounded-lg text-xs font-mono bg-card text-foreground"
                  />
                </div>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}
