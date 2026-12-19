import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import {
  getDeviceFingerprint,
  validateLicenseKey,
  buildLicenseKey,
  activateLicense,
  getLicenseInfo,
  isShortLicenseCode,
  extractLicenseInput,
  _resetTrialForTesting,
  type LicensePayload,
} from './license';

vi.mock('./teamTrial', () => ({ getTeamTrial: async () => null }));

describe('Local & Team Licensing System', () => {
  beforeEach(() => {
    _resetTrialForTesting();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('generates consistent device fingerprint', async () => {
    const fp1 = await getDeviceFingerprint();
    const fp2 = await getDeviceFingerprint();
    expect(fp1).toBe(fp2);
    expect(fp1.length).toBeGreaterThan(8);
  });

  it('detects short FTR activation codes accurately', () => {
    expect(isShortLicenseCode('FTR-AB12-CD34-EF56')).toBe(true);
    expect(isShortLicenseCode(' ftr-a1b2-c3d4-e5f6 ')).toBe(true);
    expect(isShortLicenseCode('eyJ.sig')).toBe(false);
  });

  it('extracts short codes or signed tokens from full customer WhatsApp messages', () => {
    const msgShort = 'مرحباً العميل،\nكود التفعيل السريع: ftr-s3ff-7x8j-vxsv\nافتح التطبيق...';
    expect(extractLicenseInput(msgShort)).toBe('FTR-S3FF-7X8J-VXSV');

    const fakeSig = 'a'.repeat(64);
    const fakeB64 = 'eyJ0eXBlIjoibGljZW5zZSIsImN1c3RvbWVyTmFtZSI6IlRlc3QifQ==';
    const msgToken = `بيانات التفعيل:\nكود التفعيل: FTR-8KNC-KLTL-2UEX\nأو المفتاح الكامل:\n${fakeB64}.${fakeSig}\nشكراً`;
    expect(extractLicenseInput(msgToken)).toBe(`${fakeB64}.${fakeSig}`);
  });

  it('validates a valid signed license key', async () => {
    const device = await getDeviceFingerprint();
    const payload: LicensePayload = {
      device,
      customerName: 'Test Client',
      issuedAt: new Date().toISOString(),
      expiryAt: new Date(Date.now() + 86400000 * 30).toISOString(),
      type: 'license',
    };

    const key = await buildLicenseKey(payload);
    const result = await validateLicenseKey(key, device);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.payload.customerName).toBe('Test Client');
    }
  });

  it('rejects key for wrong device', async () => {
    const device = await getDeviceFingerprint();
    const payload: LicensePayload = {
      device: 'wrong-device-id',
      customerName: 'Test Client',
      issuedAt: new Date().toISOString(),
      expiryAt: new Date(Date.now() + 86400000 * 30).toISOString(),
      type: 'license',
    };

    const key = await buildLicenseKey(payload);
    const result = await validateLicenseKey(key, device);
    expect(result.ok).toBe(false);
  });

  it('supports lifetime licenses that stay valid across future decades', async () => {
    const device = await getDeviceFingerprint();
    const payload: LicensePayload = {
      type: 'license',
      scope: 'device',
      device,
      customerName: 'متجر البركة',
      issuedAt: '2026-12-03T00:00:00.000Z',
      lifetime: true,
      expiryAt: '2099-12-31T23:59:59.000Z',
    };

    const key = await buildLicenseKey(payload);
    const act = await activateLicense(key);
    expect(act.ok).toBe(true);

    vi.useFakeTimers();
    vi.setSystemTime(new Date('2055-06-15T12:00:00.000Z'));

    const info = await getLicenseInfo();
    expect(info.status).toBe('active');
    expect(info.isLifetime).toBe(true);
    expect(info.isReadOnly).toBe(false);
    expect(info.customerName).toBe('متجر البركة');
  });

  it('supports team-wide licenses across different devices of the same team', async () => {
    const teamA = '11111111-1111-4111-8111-111111111111';
    const teamB = '22222222-2222-4222-8222-222222222222';
    const payload: LicensePayload = {
      type: 'license',
      scope: 'team',
      teamId: teamA,
      keyId: 'FTR-TEAM-9999-AAAA',
      customerName: 'سلسلة صيدليات النور',
      issuedAt: new Date().toISOString(),
      lifetime: true,
      expiryAt: '2099-12-31T23:59:59.000Z',
    };

    const teamKey = await buildLicenseKey(payload);

    // Works for any member in teamA via syncedTeamLicenseKey even with zero local activation
    const unlockedInfo = await getLicenseInfo({ teamId: teamA, syncedTeamLicenseKey: teamKey });
    expect(unlockedInfo.status).toBe('active');
    expect(unlockedInfo.scope).toBe('team');
    expect(unlockedInfo.isLifetime).toBe(true);
    expect(unlockedInfo.isReadOnly).toBe(false);
    expect(unlockedInfo.customerName).toBe('سلسلة صيدليات النور');

    // Rejected for teamB
    const wrongTeam = await validateLicenseKey(teamKey, {
      deviceFingerprint: await getDeviceFingerprint(),
      teamId: teamB,
    });
    expect(wrongTeam.ok).toBe(false);
    const fallbackTrial = await getLicenseInfo({ teamId: teamB, syncedTeamLicenseKey: teamKey });
    expect(fallbackTrial).toMatchObject({ status: 'unverified', isReadOnly: true });
  });

  it('activates valid key and updates license status', async () => {
    const device = await getDeviceFingerprint();
    const payload: LicensePayload = {
      device,
      customerName: 'Al-Noor Supermarket',
      issuedAt: new Date().toISOString(),
      expiryAt: new Date(Date.now() + 86400000 * 365).toISOString(),
      type: 'license',
    };

    const key = await buildLicenseKey(payload);
    const actResult = await activateLicense(key);
    expect(actResult.ok).toBe(true);

    const info = await getLicenseInfo();
    expect(info.status).toBe('active');
    expect(info.isReadOnly).toBe(false);
    expect(info.customerName).toBe('Al-Noor Supermarket');
  });

  it('starts trial if no active key present', async () => {
    const info = await getLicenseInfo();
    expect(info.status).toBe('trial');
    expect(info.isReadOnly).toBe(false);
    expect(info.trialEndsAt).toBeDefined();
  });

  it('enforces read-only mode on expired signed license and expired trial', async () => {
    const device = await getDeviceFingerprint();
    const expiredPayload: LicensePayload = {
      device,
      customerName: 'Expired Co',
      issuedAt: '2025-01-01T00:00:00.000Z',
      expiryAt: '2025-02-01T00:00:00.000Z',
      type: 'license',
    };
    const expiredKey = await buildLicenseKey(expiredPayload);
    await activateLicense(expiredKey);
    const expiredInfo = await getLicenseInfo();
    expect(expiredInfo.status).toBe('expired');
    expect(expiredInfo.isReadOnly).toBe(true);

    _resetTrialForTesting();
    vi.useFakeTimers();
    const baseTime = new Date('2026-01-01T00:00:00.000Z');
    vi.setSystemTime(baseTime);
    const activeTrial = await getLicenseInfo();
    expect(activeTrial.status).toBe('trial');
    expect(activeTrial.isReadOnly).toBe(false);

    vi.setSystemTime(new Date(baseTime.getTime() + 15 * 86400000));
    const endedTrial = await getLicenseInfo();
    expect(endedTrial.status).toBe('expired');
    expect(endedTrial.isReadOnly).toBe(true);
  });

  it('F15 & Section 4: UI/guard contracts expose retry verification, visible read-only errors, working download, and clear cloud sync wording', async () => {
    const { readFileSync } = await import('node:fs');
    const { resolve } = await import('node:path');
    const root = process.cwd();

    const appCtxSrc = readFileSync(resolve(root, 'src/context/AppContext.tsx'), 'utf8');
    expect(appCtxSrc).toContain('read-only-write-blocked');
    expect(appCtxSrc).toContain('Changes were not saved: license verification is required (read-only mode).');
    expect(appCtxSrc).toContain('license-retry-verification');
    expect(appCtxSrc).toContain('dispatch: (action: Action) => boolean');

    const topHeaderSrc = readFileSync(resolve(root, 'src/components/layout/TopHeader.tsx'), 'utf8');
    expect(topHeaderSrc).toContain('data-license-retry-header');
    expect(topHeaderSrc).toContain('onRetryLicense');

    const layoutSrc = readFileSync(resolve(root, 'src/components/Layout.tsx'), 'utf8');
    expect(layoutSrc).toContain('data-license-retry-banner');
    expect(layoutSrc).toContain('handleRetryLicenseVerification');

    const licenseSettingsSrc = readFileSync(resolve(root, 'src/components/settings/LicenseSettings.tsx'), 'utf8');
    expect(licenseSettingsSrc).toContain('data-license-retry');
    expect(licenseSettingsSrc).toContain('retryVerification');
    expect(licenseSettingsSrc).not.toContain('bg-white');

    const cloudSyncSrc = readFileSync(resolve(root, 'src/components/settings/CloudSyncSettings.tsx'), 'utf8');
    expect(cloudSyncSrc).toContain('Active Team Cloud Sync (Supabase)');
    expect(cloudSyncSrc).toContain('Optional GitHub Gist Backup Sync');
    expect(cloudSyncSrc).not.toContain('Disabled (Local only)');
    expect(cloudSyncSrc).not.toContain('bg-white');

    const syncReviewSrc = readFileSync(resolve(root, 'src/components/SyncReview.tsx'), 'utf8');
    expect(syncReviewSrc).toContain('buildSyncRecoveryExport');
    expect(syncReviewSrc).toContain('saveFile(');
  });
});
