// ============================================================
// Fatora ERP - نظام الترخيص المحلي والسحابي (Local + Cloud Licensing)
// ------------------------------------------------------------
// - بصمة جهاز (device fingerprint) ومعرّف الفريق (teamId).
// - دعم المفاتيح الموقّعة HMAC (جهاز واحد أو فريق كامل، محدد المدة أو مدى الحياة).
// - دعم أكواد التفعيل المختصرة (FTR-XXXX-XXXX-XXXX) عبر Edge Function license-manager.
// - تتبع فتح التطبيق والموقع الجغرافي وحالة التفعيل/الإيقاف/الإلغاء عن بُعد.
// - فترة تجربة مجانية 14 يومًا قبل التحول التلقائي لوضع القراءة فقط.
// ============================================================

import { isTauri } from '@/db/fileStore';
import { APP_VERSION } from '@/services/updateCatalog';
import { getTeamTrial } from './teamTrial';

export type LicenseStatus = 'trial' | 'active' | 'expired' | 'unverified';
export type LicenseScope = 'device' | 'team' | 'unbound';
export type RemoteLicenseStatus = 'active' | 'suspended' | 'revoked' | 'expired' | 'device_reset';

export interface LicenseInfo {
  status: LicenseStatus;
  deviceFingerprint: string;
  scope?: LicenseScope;
  teamId?: string;
  keyCode?: string;
  isLifetime?: boolean;
  activatedAt?: string;
  expiryAt?: string;       // تاريخ انتهاء الصلاحية (active / محدود المدة)
  trialStartedAt?: string; // بداية فترة التجربة
  trialClockOffset?: number;
  trialEndsAt?: string;    // نهاية فترة التجربة (14 يومًا)
  licenseKey?: string;
  customerName?: string;
  remoteStatus?: RemoteLicenseStatus;
  revokedReason?: string;
  isReadOnly: boolean;     // true عند انتهاء الصلاحية أو الإيقاف/الإلغاء (قراءة فقط)
}

export interface LicensePayload {
  device?: string;
  teamId?: string;
  scope?: LicenseScope;
  keyId?: string;
  customerName: string;
  issuedAt: string;
  expiryAt: string | null;
  lifetime?: boolean;
  type: 'license';
}

export interface DeviceTelemetry {
  deviceFingerprint: string;
  hostname: string | null;
  osInfo: string | null;
  appVersion: string;
}

export interface LicenseQueryContext {
  teamId?: string | null;
  syncedTeamLicenseKey?: string | null;
}

interface RemoteOverrideState {
  keyId: string;
  status: RemoteLicenseStatus;
  reason?: string | null;
  customerLabel?: string | null;
  isLifetime?: boolean;
  expiresAt?: string | null;
  checkedAt: string;
}

const TRIAL_DAYS = 14;
const TRIAL_STORAGE_KEY = 'fatora_trial_start';
const LICENSE_STORAGE_KEY = 'fatora_active_license';
const REMOTE_OVERRIDE_STORAGE_KEY = 'fatora_license_remote_state';
const LEGACY_TRIAL_STORAGE_KEY = 'easy_store_trial_start';
const LEGACY_LICENSE_STORAGE_KEY = 'easy_store_active_license';

const SHORT_CODE_RE = /^FTR-[A-Z0-9]{4}-[A-Z0-9]{4}-[A-Z0-9]{4}$/i;
const memStorage: Record<string, string> = {};

function safeGetItem(key: string): string | null {
  if (typeof localStorage !== 'undefined' && localStorage.getItem) {
    return localStorage.getItem(key);
  }
  return memStorage[key] ?? null;
}

function safeSetItem(key: string, value: string): void {
  if (typeof localStorage !== 'undefined' && localStorage.setItem) {
    localStorage.setItem(key, value);
  } else {
    memStorage[key] = value;
  }
}

function safeRemoveItem(key: string): void {
  if (typeof localStorage !== 'undefined' && localStorage.removeItem) {
    localStorage.removeItem(key);
  } else {
    delete memStorage[key];
  }
}

const LICENSE_SIGNING_SECRET = 'fatora_erp_license_signing_v1';
const LEGACY_LICENSE_SIGNING_SECRET = 'easy_store_license_signing_v1';

export function isShortLicenseCode(value: string): boolean {
  return SHORT_CODE_RE.test(value.trim());
}

/**
 * Extracts a clean activation code (`FTR-XXXX-XXXX-XXXX`) or signed HMAC token
 * (`<b64>.<hex>`) even if the user pasted a full WhatsApp message containing surrounding text.
 */
export function extractLicenseInput(raw: string): string {
  const trimmed = String(raw || '').trim();
  if (!trimmed) return '';
  if (!/\s/.test(trimmed) && (SHORT_CODE_RE.test(trimmed) || /^[A-Za-z0-9+/=_-]{16,}\.[0-9a-fA-F]{16,}$/.test(trimmed))) {
    return trimmed;
  }
  const shortMatch = /FTR-[A-Z0-9]{4}-[A-Z0-9]{4}-[A-Z0-9]{4}/i.exec(trimmed);
  const tokenMatch = /([A-Za-z0-9+/=_-]{20,}\.[0-9a-fA-F]{32,128})/.exec(trimmed);
  if (shortMatch && isSupabaseConfigured()) {
    return shortMatch[0].toUpperCase();
  }
  if (tokenMatch) {
    return tokenMatch[1];
  }
  if (shortMatch) {
    return shortMatch[0].toUpperCase();
  }
  return trimmed;
}

function isSupabaseConfigured(): boolean {
  if (typeof process !== 'undefined' && process.env && (process.env.VITEST || process.env.NODE_ENV === 'test')) {
    return false;
  }
  const url = String(import.meta.env.VITE_SUPABASE_URL || '');
  const key = String(import.meta.env.VITE_SUPABASE_ANON_KEY || '');
  return Boolean(url && key && !url.includes('placeholder.supabase.co') && !key.includes('placeholder_key'));
}

async function sha256(input: string): Promise<string> {
  try {
    if (typeof crypto !== 'undefined' && crypto.subtle) {
      const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(input));
      return Array.from(new Uint8Array(buf)).map(b => b.toString(16).padStart(2, '0')).join('');
    }
  } catch { /* fallback */ }
  let h1 = 0xdeadbeef, h2 = 0x41c6ce57;
  for (let i = 0; i < input.length; i++) {
    const ch = input.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (h2 >>> 0).toString(16).padStart(8, '0') + (h1 >>> 0).toString(16).padStart(8, '0');
}

export async function getDeviceTelemetry(): Promise<DeviceTelemetry> {
  const parts: string[] = [];
  let hostname: string | null = null;
  let osInfo: string | null = null;

  if (isTauri()) {
    try {
      const os = await import('@tauri-apps/plugin-os');
      parts.push('tauri');
      try {
        hostname = (await os.hostname()) || null;
        parts.push(hostname || 'unknown');
      } catch { /* ignore */ }
      let plat = '';
      let arch = '';
      let ver = '';
      try { plat = os.platform(); parts.push(plat); } catch { /* ignore */ }
      try { arch = os.arch(); parts.push(arch); } catch { /* ignore */ }
      try { ver = String(os.version()); parts.push(ver); } catch { /* ignore */ }
      osInfo = [plat, ver, arch].filter(Boolean).join(' ') || 'Tauri Desktop';
    } catch {
      parts.push('tauri-unknown');
      osInfo = 'Tauri Desktop';
    }
  } else {
    parts.push('web');
    if (typeof navigator !== 'undefined') {
      parts.push(navigator.userAgent);
      parts.push(navigator.language);
      osInfo = navigator.platform || navigator.userAgent.slice(0, 64);
    }
    if (typeof screen !== 'undefined') {
      parts.push(`${screen.width}x${screen.height}x${screen.colorDepth}`);
    }
    if (typeof Intl !== 'undefined') {
      parts.push(Intl.DateTimeFormat().resolvedOptions().timeZone || '');
    }
    if (typeof location !== 'undefined') {
      hostname = location.hostname || null;
    }
  }

  return {
    deviceFingerprint: await sha256(parts.join('|')),
    hostname,
    osInfo,
    appVersion: APP_VERSION,
  };
}

export async function getDeviceFingerprint(): Promise<string> {
  const telemetry = await getDeviceTelemetry();
  return telemetry.deviceFingerprint;
}

async function signLicense(message: string, secret: string = LICENSE_SIGNING_SECRET): Promise<string> {
  try {
    if (typeof crypto !== 'undefined' && crypto.subtle) {
      const enc = new TextEncoder().encode(secret);
      const key = await crypto.subtle.importKey(
        'raw', enc, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'],
      );
      const sig = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(message));
      return Array.from(new Uint8Array(sig)).map(b => b.toString(16).padStart(2, '0')).join('');
    }
  } catch { /* fallback */ }
  return sha256(secret + message);
}

function decodeBase64Utf8(b64: string): string {
  const rawStr = atob(b64);
  try {
    return decodeURIComponent(escape(rawStr));
  } catch {
    return rawStr;
  }
}

function encodeBase64Utf8(str: string): string {
  try {
    return btoa(unescape(encodeURIComponent(str)));
  } catch {
    return btoa(str);
  }
}

function resolvePayloadLifetime(payload: LicensePayload): boolean {
  if (payload.lifetime === true) return true;
  if (!payload.expiryAt) return true;
  return String(payload.expiryAt).startsWith('2099-');
}

function resolvePayloadScope(payload: LicensePayload): LicenseScope {
  if (payload.scope === 'team' || (payload.teamId && !payload.device)) return 'team';
  if (payload.scope === 'unbound') return 'unbound';
  return 'device';
}

export async function validateLicenseKey(
  key: string,
  expectedContext: string | { deviceFingerprint: string; teamId?: string | null },
): Promise<{ ok: true; payload: LicensePayload } | { ok: false; error: string }> {
  const trimmed = key.trim();
  const dot = trimmed.lastIndexOf('.');
  if (dot <= 0 || dot >= trimmed.length - 1) {
    return { ok: false, error: 'صيغة المفتاح غير صحيحة' };
  }
  const payloadB64 = trimmed.substring(0, dot);
  const signature = trimmed.substring(dot + 1);
  let payloadStr: string;
  try {
    payloadStr = decodeBase64Utf8(payloadB64);
  } catch {
    return { ok: false, error: 'تعذّر فك ترميز المفتاح' };
  }

  const sigLower = signature.toLowerCase();
  const matchesSig = (expectedSig: string) => {
    if (expectedSig.length !== sigLower.length) return false;
    let mismatch = 0;
    for (let i = 0; i < expectedSig.length; i++) {
      mismatch |= expectedSig.charCodeAt(i) ^ sigLower.charCodeAt(i % sigLower.length);
    }
    return mismatch === 0;
  };
  const expectedNew = await signLicense(payloadStr, LICENSE_SIGNING_SECRET);
  const expectedLegacy = await signLicense(payloadStr, LEGACY_LICENSE_SIGNING_SECRET);
  if (!matchesSig(expectedNew) && !matchesSig(expectedLegacy)) {
    return { ok: false, error: 'التوقيع غير صالح — مفتاح مزيف أو معبث' };
  }

  let payload: LicensePayload;
  try {
    payload = JSON.parse(payloadStr) as LicensePayload;
  } catch {
    return { ok: false, error: 'بيانات الترخيص تالفة' };
  }
  if (payload.type !== 'license') {
    return { ok: false, error: 'نوع المفتاح غير مدعوم' };
  }

  const expectedDevice = typeof expectedContext === 'string' ? expectedContext : expectedContext.deviceFingerprint;
  const expectedTeamId = typeof expectedContext === 'string' ? null : (expectedContext.teamId ?? null);
  const scope = resolvePayloadScope(payload);

  if (scope === 'team') {
    if (!expectedTeamId || !payload.teamId || payload.teamId !== expectedTeamId) {
      return { ok: false, error: 'هذا المفتاح مخصص لفريق آخر — سجّل الدخول بحساب الفريق الصحيح' };
    }
  } else if (payload.device !== expectedDevice) {
    return { ok: false, error: 'هذا المفتاح مخصص لجهاز آخر' };
  }

  if (!resolvePayloadLifetime(payload) && payload.expiryAt) {
    const expiry = new Date(payload.expiryAt).getTime();
    if (Number.isNaN(expiry)) {
      return { ok: false, error: 'تاريخ انتهاء غير صالح' };
    }
  }

  return { ok: true, payload };
}

function readRemoteOverride(): RemoteOverrideState | null {
  const raw = safeGetItem(REMOTE_OVERRIDE_STORAGE_KEY);
  if (!raw) return null;
  try {
    return JSON.parse(raw) as RemoteOverrideState;
  } catch {
    return null;
  }
}

function writeRemoteOverride(override: RemoteOverrideState | null): void {
  if (!override) {
    safeRemoveItem(REMOTE_OVERRIDE_STORAGE_KEY);
    return;
  }
  safeSetItem(REMOTE_OVERRIDE_STORAGE_KEY, JSON.stringify(override));
}

async function callLicenseEdgeFunction(payload: Record<string, unknown>): Promise<Record<string, unknown> | null> {
  if (!isSupabaseConfigured()) return null;
  try {
    const { supabase } = await import('@/services/supabase');
    const getFreshHeaders = async (forceRefresh = false): Promise<Record<string, string> | undefined> => {
      try {
        if (!forceRefresh && typeof supabase.auth?.getSession === 'function') {
          const { data } = await supabase.auth.getSession();
          const session = data?.session;
          const nowSec = Math.floor(Date.now() / 1000);
          if (session?.access_token && (!session.expires_at || session.expires_at > nowSec + 60)) {
            return { Authorization: `Bearer ${session.access_token}` };
          }
        }
        if (typeof supabase.auth?.refreshSession === 'function') {
          const { data } = await supabase.auth.refreshSession();
          if (data?.session?.access_token) {
            return { Authorization: `Bearer ${data.session.access_token}` };
          }
        }
      } catch {
        /* ignore auth refresh failure */
      }
      return undefined;
    };

    const headers = await getFreshHeaders(false);
    let res = await supabase.functions.invoke('license-manager', {
      body: payload,
      ...(headers ? { headers } : {}),
    });

    const errStatus = (res.error as { context?: Response; status?: number } | null)?.context?.status
      ?? (res.error as { status?: number } | null)?.status;
    if (res.error && (errStatus === 401 || errStatus === 403)) {
      const refreshedHeaders = await getFreshHeaders(true);
      if (refreshedHeaders) {
        res = await supabase.functions.invoke('license-manager', {
          body: payload,
          headers: refreshedHeaders,
        });
      }
    }

    const { data, error } = res;
    if (error) {
      const ctx = (error as { context?: Response })?.context;
      if (ctx && typeof ctx.json === 'function') {
        try {
          const errBody = (await ctx.json()) as Record<string, unknown>;
          return errBody;
        } catch {
          return { ok: false, error: error.message };
        }
      }
      return { ok: false, error: error.message };
    }
    return (data as Record<string, unknown>) || null;
  } catch {
    return null;
  }
}

function buildInfoFromPayload(
  payload: LicensePayload,
  signedToken: string,
  device: string,
  extra?: { keyCode?: string; remoteOverride?: RemoteOverrideState | null },
): LicenseInfo {
  const scope = resolvePayloadScope(payload);
  const isLifetime = resolvePayloadLifetime(payload);
  const keyIdentifier = extra?.keyCode || payload.keyId || signedToken;
  const override = extra?.remoteOverride;
  const overrideMatches = Boolean(override && (override.keyId === keyIdentifier || override.keyId === payload.keyId));

  if (overrideMatches && override && (override.status === 'suspended' || override.status === 'revoked' || override.status === 'expired' || override.status === 'device_reset')) {
    return {
      status: 'expired',
      scope,
      teamId: payload.teamId,
      keyCode: keyIdentifier,
      isLifetime: override.isLifetime ?? isLifetime,
      deviceFingerprint: device,
      activatedAt: payload.issuedAt,
      expiryAt: override.isLifetime ? undefined : (override.expiresAt || payload.expiryAt || undefined),
      licenseKey: signedToken,
      customerName: override.customerLabel || payload.customerName,
      remoteStatus: override.status,
      revokedReason: override.reason || undefined,
      isReadOnly: true,
    };
  }

  const effectiveLifetime = overrideMatches && override?.isLifetime !== undefined ? override.isLifetime : isLifetime;
  const effectiveExpiry = effectiveLifetime ? undefined : (overrideMatches && override?.expiresAt ? override.expiresAt : payload.expiryAt || undefined);
  const expiryMs = effectiveExpiry ? new Date(effectiveExpiry).getTime() : Number.POSITIVE_INFINITY;
  const expiredByClock = !effectiveLifetime && Number.isFinite(expiryMs) && Date.now() > expiryMs;

  return {
    status: expiredByClock ? 'expired' : 'active',
    scope,
    teamId: payload.teamId,
    keyCode: extra?.keyCode || payload.keyId,
    isLifetime: effectiveLifetime,
    deviceFingerprint: device,
    activatedAt: payload.issuedAt,
    expiryAt: effectiveExpiry,
    licenseKey: signedToken,
    customerName: (overrideMatches && override?.customerLabel) || payload.customerName,
    remoteStatus: 'active',
    isReadOnly: expiredByClock,
  };
}

// ============================================================
// تفعيل الترخيص (مفتاح مختصر FTR-... أو مفتاح أوفلاين موقّع)
// ============================================================
export async function activateLicense(
  key: string,
  options?: { teamId?: string | null },
): Promise<{ ok: true; info: LicenseInfo } | { ok: false; error: string }> {
  const cleaned = extractLicenseInput(key);
  if (!cleaned) {
    return { ok: false, error: 'أدخل مفتاح التفعيل أولاً' };
  }

  const telemetry = await getDeviceTelemetry();
  const teamId = options?.teamId ?? null;

  // 1. Short cloud activation code (FTR-XXXX-XXXX-XXXX)
  if (isShortLicenseCode(cleaned)) {
    if (!isSupabaseConfigured()) {
      return { ok: false, error: 'الكود المختصر يتطلب اتصالاً بخدمة التفعيل — استخدم المفتاح الكامل للعمل أوفلاين' };
    }
    const resp = await callLicenseEdgeFunction({
      action: 'activate',
      key: cleaned.toUpperCase(),
      deviceFingerprint: telemetry.deviceFingerprint,
      teamId,
      hostname: telemetry.hostname,
      osInfo: telemetry.osInfo,
      appVersion: telemetry.appVersion,
    });
    if (!resp) {
      return { ok: false, error: 'تعذّر الاتصال بخادم التحقق — تحقق من الإنترنت وحاول مجدداً' };
    }
    if (resp.ok !== true || typeof resp.signedToken !== 'string') {
      return { ok: false, error: String(resp.error || 'فشل تفعيل المفتاح') };
    }

    const token = resp.signedToken;
    const verified = await validateLicenseKey(token, { deviceFingerprint: telemetry.deviceFingerprint, teamId });
    if (!verified.ok) {
      return { ok: false, error: verified.error };
    }
    writeRemoteOverride(null);
    const info = buildInfoFromPayload(verified.payload, token, telemetry.deviceFingerprint, {
      keyCode: typeof resp.keyCode === 'string' ? resp.keyCode : verified.payload.keyId,
    });
    safeSetItem(LICENSE_STORAGE_KEY, JSON.stringify(info));
    return { ok: true, info };
  }

  // 2. Signed offline HMAC token (payload.signature)
  const result = await validateLicenseKey(cleaned, { deviceFingerprint: telemetry.deviceFingerprint, teamId });
  if (!result.ok) return result;

  // Try optional online registration/status check when internet is available
  let finalToken = cleaned;
  let keyCode = result.payload.keyId;
  if (isSupabaseConfigured()) {
    const resp = await callLicenseEdgeFunction({
      action: 'activate',
      key: cleaned,
      deviceFingerprint: telemetry.deviceFingerprint,
      teamId,
      hostname: telemetry.hostname,
      osInfo: telemetry.osInfo,
      appVersion: telemetry.appVersion,
    });
    if (resp && resp.ok === false && (resp.status === 'suspended' || resp.status === 'revoked' || resp.status === 'expired')) {
      return { ok: false, error: String(resp.error || 'تم إيقاف هذا الترخيص من الإدارة') };
    }
    if (resp && resp.ok === true) {
      if (typeof resp.signedToken === 'string') finalToken = resp.signedToken;
      if (typeof resp.keyCode === 'string') keyCode = resp.keyCode;
    }
  }

  writeRemoteOverride(null);
  const info = buildInfoFromPayload(result.payload, finalToken, telemetry.deviceFingerprint, { keyCode });
  safeSetItem(LICENSE_STORAGE_KEY, JSON.stringify(info));
  return { ok: true, info };
}

// ============================================================
// مزامنة الحالة وفتح التطبيق والموقع الجغرافي مع مركز التحكم
// ============================================================
export async function syncLicenseHeartbeat(
  options?: LicenseQueryContext & { recordOpen?: boolean; current?: LicenseInfo },
): Promise<{ changed: boolean }> {
  if (!isSupabaseConfigured()) return { changed: false };
  const current = options?.current ?? await getLicenseInfo(options);
  if (!current.licenseKey && !options?.teamId) return { changed: false };

  const telemetry = await getDeviceTelemetry();
  const resp = await callLicenseEdgeFunction({
    action: 'heartbeat',
    keyCode: current.keyCode || null,
    signedToken: current.licenseKey || options?.syncedTeamLicenseKey || null,
    deviceFingerprint: telemetry.deviceFingerprint,
    teamId: options?.teamId ?? current.teamId ?? null,
    hostname: telemetry.hostname,
    osInfo: telemetry.osInfo,
    appVersion: telemetry.appVersion,
    recordOpen: options?.recordOpen !== false,
  });

  if (!resp || resp.ok !== true || resp.registered !== true) {
    return { changed: false };
  }

  const remoteStatus = (resp.status as RemoteLicenseStatus) || 'active';
  const keyId = String(resp.keyCode || current.keyCode || current.licenseKey || '');

  // If admin issued/activated a team license or updated token on server, apply it locally
  if (typeof resp.signedToken === 'string' && resp.signedToken !== current.licenseKey && remoteStatus === 'active') {
    const valid = await validateLicenseKey(resp.signedToken, {
      deviceFingerprint: telemetry.deviceFingerprint,
      teamId: options?.teamId ?? null,
    });
    if (valid.ok) {
      const updatedInfo = buildInfoFromPayload(valid.payload, resp.signedToken, telemetry.deviceFingerprint, {
        keyCode: keyId,
      });
      safeSetItem(LICENSE_STORAGE_KEY, JSON.stringify(updatedInfo));
    }
  }

  if (remoteStatus === 'device_reset') {
    deactivateLicense();
    return { changed: true };
  }

  writeRemoteOverride({
    keyId,
    status: remoteStatus,
    reason: typeof resp.revokedReason === 'string' ? resp.revokedReason : null,
    customerLabel: typeof resp.customerLabel === 'string' ? resp.customerLabel : null,
    isLifetime: typeof resp.isLifetime === 'boolean' ? resp.isLifetime : undefined,
    expiresAt: typeof resp.expiresAt === 'string' ? resp.expiresAt : null,
    checkedAt: new Date().toISOString(),
  });

  return { changed: true };
}

function startTrialIfNeeded(): string {
  let start = safeGetItem(TRIAL_STORAGE_KEY) || safeGetItem(LEGACY_TRIAL_STORAGE_KEY);
  if (!start) {
    start = new Date().toISOString();
    safeSetItem(TRIAL_STORAGE_KEY, start);
  }
  return start;
}

function trialEndsAt(startISO: string): string {
  const start = new Date(startISO);
  start.setDate(start.getDate() + TRIAL_DAYS);
  return start.toISOString();
}

export function deactivateLicense(): void {
  safeRemoveItem(LICENSE_STORAGE_KEY);
  safeRemoveItem(LEGACY_LICENSE_STORAGE_KEY);
  safeRemoveItem(REMOTE_OVERRIDE_STORAGE_KEY);
}

// ============================================================
// الحصول على حالة الترخيص الحالية (جهاز / فريق / فترة تجريبية)
// ============================================================
export async function getLicenseInfo(options?: LicenseQueryContext): Promise<LicenseInfo> {
  const device = await getDeviceFingerprint();
  const teamId = options?.teamId ?? null;
  const remoteOverride = readRemoteOverride();

  // 1. أولوية لمفتاح الفريق المتزامن عبر Supabase لجميع أجهزة الفريق
  if (options?.syncedTeamLicenseKey && teamId) {
    const teamCheck = await validateLicenseKey(options.syncedTeamLicenseKey, { deviceFingerprint: device, teamId });
    if (teamCheck.ok && resolvePayloadScope(teamCheck.payload) === 'team') {
      return buildInfoFromPayload(teamCheck.payload, options.syncedTeamLicenseKey, device, { remoteOverride });
    }
  }

  // 2. الترخيص المحفوظ محلياً
  const stored = safeGetItem(LICENSE_STORAGE_KEY) || safeGetItem(LEGACY_LICENSE_STORAGE_KEY);
  if (stored) {
    try {
      const info = JSON.parse(stored) as LicenseInfo;
      if (info.licenseKey) {
        const verified = await validateLicenseKey(info.licenseKey, { deviceFingerprint: device, teamId });
        if (verified.ok) {
          return buildInfoFromPayload(verified.payload, info.licenseKey, device, {
            keyCode: info.keyCode || verified.payload.keyId,
            remoteOverride,
          });
        }
      }
    } catch {
      /* بيانات تالفة — نكمل لفترة التجربة */
    }
  }

  // A cloud team never falls back to a fresh device-local trial.
  if (teamId) {
    const trial = await getTeamTrial(teamId);
    if (!trial) return { status: 'unverified', deviceFingerprint: device, isReadOnly: true };
    return { ...trial, teamId, status: trial.isReadOnly ? 'expired' : 'trial', deviceFingerprint: device };
  }
  if (isSupabaseConfigured()) return { status: 'unverified', deviceFingerprint: device, isReadOnly: true };

  // Standalone installations without a cloud account.
  const trialStart = startTrialIfNeeded();
  const trialEnd = trialEndsAt(trialStart);
  const now = Date.now();
  if (now > new Date(trialEnd).getTime()) {
    return {
      status: 'expired',
      deviceFingerprint: device,
      trialStartedAt: trialStart,
      trialEndsAt: trialEnd,
      isReadOnly: true,
    };
  }
  return {
    status: 'trial',
    deviceFingerprint: device,
    trialStartedAt: trialStart,
    trialEndsAt: trialEnd,
    isReadOnly: false,
  };
}

export function _resetTrialForTesting(): void {
  safeRemoveItem(TRIAL_STORAGE_KEY);
  safeRemoveItem(LICENSE_STORAGE_KEY);
  safeRemoveItem(REMOTE_OVERRIDE_STORAGE_KEY);
  safeRemoveItem(LEGACY_TRIAL_STORAGE_KEY);
  safeRemoveItem(LEGACY_LICENSE_STORAGE_KEY);
}

export function getTrialDaysRemaining(info: LicenseInfo): number {
  if (info.status !== 'trial' || !info.trialEndsAt) return 0;
  const ms = new Date(info.trialEndsAt).getTime() - Date.now() - (info.trialClockOffset || 0);
  return Math.max(0, Math.ceil(ms / (1000 * 60 * 60 * 24)));
}

export async function buildLicenseKey(payload: LicensePayload): Promise<string> {
  const payloadStr = JSON.stringify(payload);
  const b64 = encodeBase64Utf8(payloadStr);
  const sig = await signLicense(payloadStr);
  return `${b64}.${sig}`;
}
