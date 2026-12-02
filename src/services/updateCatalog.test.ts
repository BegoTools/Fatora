import { describe, expect, it } from 'vitest';
import {
  compareSemVer,
  evaluateUpdatePolicy,
  parseReleaseCatalog,
  selectPlatformRelease,
} from './updateCatalog';
import {
  buildReleaseCatalogAndTauriManifest,
  evaluateIdempotentPublish,
  filterAllowlistedArtifacts,
  markVersionYanked,
// @ts-expect-error Pure ESM release helper script has no TypeScript declaration file
} from '../../scripts/release-tools.mjs';

const VALID_SHA = 'a'.repeat(64);
const VALID_COMMIT = 'e8eac39';

function makeSampleBuilt(overrides: Record<string, unknown> = {}) {
  return buildReleaseCatalogAndTauriManifest({
    version: '1.1.0',
    commitSha: VALID_COMMIT,
    channel: 'stable',
    updateType: 'normal',
    downloadUrl: 'https://github.com/BegoTools/BegoTools-Fatora-Releases/releases/download/v1.1.0/Fatora_1.1.0_x64-setup.exe',
    supportUrl: 'https://github.com/BegoTools/BegoTools-Fatora-Releases/issues',
    supportContact: 'support@fatora.example',
    signature: 'dW50cnVzdGVkIGNvbW1lbnQ6IHNpZ25hdHVyZV90ZXN0',
    sha256: VALID_SHA,
    sizeBytes: 3900000,
    publishedAtUtc: '2026-12-03T10:00:00.000Z',
    notes: {
      ar: {
        title: 'تحديث الأمان والاستقرار',
        features: ['تحسين شاشة المبيعات', 'إضافة قسم الدعم'],
        fixes: ['إصلاح حفظ الفواتير المعلقة'],
      },
      en: {
        title: 'Stability & Support Release',
        features: ['POS improvements', 'Added Support section'],
        fixes: ['Fixed suspended invoice persistence'],
      },
    },
    ...overrides,
  });
}

describe('Phase 1 W1/W4/W5/W6 release tooling and update catalog policy', () => {
  it('orders SemVer properly so 1.10.0 is newer than 1.9.0', () => {
    expect(compareSemVer('1.10.0', '1.9.0')).toBe(1);
    expect(compareSemVer('1.9.0', '1.10.0')).toBe(-1);
    expect(compareSemVer('1.0.0', '1.0.0')).toBe(0);
    expect(compareSemVer('1.0.1-beta.1', '1.0.1')).toBe(-1);
  });

  it('filters allowlisted release artifacts and enforces immutable/idempotent publishing (W1)', () => {
    const filtered = filterAllowlistedArtifacts([
      'Fatora_1.1.0_x64-setup.exe',
      'Fatora_1.1.0_x64-setup.exe.sig',
      'latest.json',
      'catalog.json',
      'fatora-updater.key',
      '.env',
      'debug.pdb',
    ]);
    expect(filtered.allowed).toEqual([
      'Fatora_1.1.0_x64-setup.exe',
      'Fatora_1.1.0_x64-setup.exe.sig',
      'latest.json',
      'catalog.json',
    ]);
    expect(filtered.rejected).toEqual(['fatora-updater.key', '.env', 'debug.pdb']);

    const built = makeSampleBuilt();
    expect(built.tauriManifest?.version).toBe('1.1.0');
    expect(built.tauriManifest?.platforms['windows-x86_64'].url).toContain('Fatora_1.1.0_x64-setup.exe');

    // Re-running with identical build confirms idempotency
    expect(
      evaluateIdempotentPublish({
        existingRecord: built.releaseRecord,
        candidateRecord: built.releaseRecord,
      }),
    ).toEqual({ action: 'confirm_existing' });

    // Same version with different binary hash throws immutability error
    const tampered = {
      ...built.releaseRecord,
      artifact: { ...built.releaseRecord.artifact, sha256: 'b'.repeat(64) },
    };
    expect(() =>
      evaluateIdempotentPublish({
        existingRecord: built.releaseRecord,
        candidateRecord: tampered,
      }),
    ).toThrow(/already exists with different build contents/);
  });

  it('supports yanking a broken release while leaving older available version intact', () => {
    const first = makeSampleBuilt({ version: '1.0.1', sha256: 'c'.repeat(64) });
    const second = makeSampleBuilt({
      version: '1.1.0',
      existingCatalog: first.catalog,
    });
    const yanked = markVersionYanked({
      catalog: second.catalog,
      version: '1.1.0',
      channel: 'stable',
    });
    expect(yanked.tauriManifest?.version).toBe('1.0.1');
    const selected = selectPlatformRelease(yanked.catalog as never, {
      platform: 'windows',
      arch: 'x86_64',
      channel: 'stable',
    });
    expect(selected?.version).toBe('1.0.1');
  });

  it('sanitizes Arabic and English release notes and rejects malformed/wrong-arch/non-HTTPS catalogs (W4, W5)', () => {
    const built = makeSampleBuilt({
      notes: {
        ar: { title: 'تحديث <script>alert(1)</script>', features: ['ميزة\nجديدة'], fixes: [] },
        en: { title: 'Release <b>1.1.0</b>', features: ['Feature 1'], fixes: [] },
      },
    });
    const parsed = parseReleaseCatalog(built.catalog);
    expect(parsed.ok).toBe(true);
    if (parsed.ok) {
      expect(parsed.catalog.releases[0].notes.ar.title).not.toContain('<script>');
      expect(parsed.catalog.releases[0].notes.en.title).not.toContain('<b>');
    }

    // Non-HTTPS URL is rejected safely
    const badCatalog = structuredClone(built.catalog);
    badCatalog.releases[0].artifact.url = 'http://insecure.example.com/setup.exe';
    const badDecision = evaluateUpdatePolicy({
      currentVersion: '1.0.0',
      rawCatalog: badCatalog,
      platform: 'windows',
      arch: 'x86_64',
      channel: 'stable',
    });
    expect(badDecision.kind).toBe('invalid_catalog');

    // Different architecture yields up_to_date (never installs wrong arch)
    const wrongArchDecision = evaluateUpdatePolicy({
      currentVersion: '1.0.0',
      rawCatalog: built.catalog,
      platform: 'windows',
      arch: 'aarch64',
      channel: 'stable',
    });
    expect(wrongArchDecision.kind).toBe('up_to_date');
  });

  it('evaluates mandatory update deadlines strictly using server UTC time and channel availability (W6)', () => {
    const mandatoryBuilt = makeSampleBuilt({
      version: '1.2.0',
      updateType: 'mandatory',
      minCompatibleVersion: '1.2.0',
      deadlineUtc: '2026-12-05T12:00:00.000Z',
    });

    // Before deadline -> normal/grace available (not blocked)
    const before = evaluateUpdatePolicy({
      currentVersion: '1.0.0',
      rawCatalog: mandatoryBuilt.catalog,
      serverNowUtc: '2026-12-05T11:59:59.000Z',
      platform: 'windows',
      arch: 'x86_64',
      channel: 'stable',
    });
    expect(before.kind).toBe('update_available');
    if (before.kind === 'update_available') {
      expect(before.urgency).toBe('mandatory_grace');
    }

    // At/after deadline -> mandatory_enforced
    const after = evaluateUpdatePolicy({
      currentVersion: '1.0.0',
      rawCatalog: mandatoryBuilt.catalog,
      serverNowUtc: '2026-12-05T12:00:00.000Z',
      platform: 'windows',
      arch: 'x86_64',
      channel: 'stable',
    });
    expect(after.kind).toBe('mandatory_enforced');

    // If customer is on beta channel without an available build, never lock them out
    const betaCatalog = {
      ...mandatoryBuilt.catalog,
      channel: 'beta',
      releases: mandatoryBuilt.catalog.releases.map((r: Record<string, unknown>) => ({ ...r, channel: 'beta', status: 'preparing' })),
    };
    const preparingBeta = evaluateUpdatePolicy({
      currentVersion: '1.0.0',
      rawCatalog: betaCatalog,
      serverNowUtc: '2026-12-10T00:00:00.000Z',
      platform: 'windows',
      arch: 'x86_64',
      channel: 'beta',
    });
    expect(preparingBeta.kind).toBe('up_to_date');
  });
});
