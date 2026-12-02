import { z } from 'zod';

export const APP_VERSION = typeof __APP_VERSION__ !== 'undefined' ? __APP_VERSION__ : '1.0.0';

export type ReleasePlatform = 'windows' | 'android' | 'ios';
export type ReleaseArch = 'x86_64' | 'aarch64' | 'universal';
export type ReleaseChannel = 'stable' | 'beta';
export type ReleaseStatus = 'preparing' | 'available' | 'yanked';
export type UpdateUrgency = 'normal' | 'mandatory';

export interface LocalizedReleaseNotes {
  title: string;
  features: string[];
  fixes: string[];
}

export interface ProductReleaseEntry {
  version: string;
  commitSha: string;
  platform: ReleasePlatform;
  arch: ReleaseArch;
  channel: ReleaseChannel;
  status: ReleaseStatus;
  publishedAtUtc: string;
  updateType: UpdateUrgency;
  minCompatibleVersion: string | null;
  deadlineUtc: string | null;
  notes: {
    ar: LocalizedReleaseNotes;
    en: LocalizedReleaseNotes;
  };
  artifact: {
    fileName: string;
    url: string;
    signature: string;
    sha256: string;
    sizeBytes: number;
  };
}

export interface ProductReleaseCatalog {
  schemaVersion: 1;
  product: 'fatora';
  channel: ReleaseChannel;
  generatedAtUtc: string;
  supportUrl: string | null;
  supportContact: string | null;
  releases: ProductReleaseEntry[];
}

export const DEFAULT_UPDATE_CONFIG = {
  catalogUrl:
    import.meta.env.VITE_UPDATE_MANIFEST_URL ||
    'https://raw.githubusercontent.com/BegoTools/BegoTools-Fatora-Releases/main/channels/stable/catalog.json',
  channel: (import.meta.env.VITE_UPDATE_CHANNEL === 'beta' ? 'beta' : 'stable') as ReleaseChannel,
  supportUrl:
    import.meta.env.VITE_SUPPORT_URL ||
    'https://github.com/BegoTools/BegoTools-Fatora-Releases/issues',
  supportContact: import.meta.env.VITE_SUPPORT_CONTACT || '',
  checkCooldownMs: 15 * 60 * 1000,
} as const;

const SEMVER_RE =
  /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?(?:\+([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?$/;

export function sanitizeReleaseText(value: string, maxLen = 280): string {
  let cleaned = '';
  for (let i = 0; i < value.length; i += 1) {
    const ch = value[i];
    const code = ch.charCodeAt(0);
    if (code < 32 || code === 127 || ch === '<' || ch === '>') {
      cleaned += ' ';
    } else {
      cleaned += ch;
    }
  }
  return cleaned.replace(/\s+/g, ' ').trim().slice(0, maxLen);
}

export interface ParsedSemVer {
  raw: string;
  major: number;
  minor: number;
  patch: number;
  prerelease: string[];
}

export function isValidSemVer(version: string): boolean {
  return typeof version === 'string' && SEMVER_RE.test(version.trim().replace(/^v/, ''));
}

export function parseSemVer(version: string): ParsedSemVer {
  const clean = String(version || '').trim().replace(/^v/, '');
  const match = SEMVER_RE.exec(clean);
  if (!match) {
    throw new Error(`Invalid SemVer: "${version}"`);
  }
  return {
    raw: clean,
    major: Number(match[1]),
    minor: Number(match[2]),
    patch: Number(match[3]),
    prerelease: match[4] ? match[4].split('.') : [],
  };
}

function comparePreParts(aParts: string[], bParts: string[]): number {
  if (aParts.length === 0 && bParts.length === 0) return 0;
  if (aParts.length === 0) return 1;
  if (bParts.length === 0) return -1;
  const len = Math.max(aParts.length, bParts.length);
  for (let i = 0; i < len; i += 1) {
    if (i >= aParts.length) return -1;
    if (i >= bParts.length) return 1;
    const a = aParts[i];
    const b = bParts[i];
    const aNum = /^\d+$/.test(a);
    const bNum = /^\d+$/.test(b);
    if (aNum && bNum) {
      const diff = Number(a) - Number(b);
      if (diff !== 0) return diff > 0 ? 1 : -1;
    } else if (aNum !== bNum) {
      return aNum ? -1 : 1;
    } else if (a !== b) {
      return a > b ? 1 : -1;
    }
  }
  return 0;
}

export function compareSemVer(a: string, b: string): number {
  const pa = parseSemVer(a);
  const pb = parseSemVer(b);
  if (pa.major !== pb.major) return pa.major > pb.major ? 1 : -1;
  if (pa.minor !== pb.minor) return pa.minor > pb.minor ? 1 : -1;
  if (pa.patch !== pb.patch) return pa.patch > pb.patch ? 1 : -1;
  return comparePreParts(pa.prerelease, pb.prerelease);
}

const httpsUrlSchema = z
  .string()
  .url()
  .refine((value) => {
    try {
      return new URL(value).protocol === 'https:';
    } catch {
      return false;
    }
  }, 'URL must use HTTPS');

const localizedNotesSchema = z.object({
  title: z.string().min(1).transform((s) => sanitizeReleaseText(s, 140)),
  features: z.array(z.string()).default([]).transform((arr) => arr.map((s) => sanitizeReleaseText(s, 240)).filter(Boolean)),
  fixes: z.array(z.string()).default([]).transform((arr) => arr.map((s) => sanitizeReleaseText(s, 240)).filter(Boolean)),
});

const releaseEntrySchema = z.object({
  version: z.string().refine(isValidSemVer, 'Invalid SemVer'),
  commitSha: z.string().regex(/^[0-9a-f]{7,64}$/i, 'Invalid commit SHA'),
  platform: z.enum(['windows', 'android', 'ios']),
  arch: z.enum(['x86_64', 'aarch64', 'universal']),
  channel: z.enum(['stable', 'beta']),
  status: z.enum(['preparing', 'available', 'yanked']),
  publishedAtUtc: z.string().refine((s) => !Number.isNaN(Date.parse(s)), 'Invalid publishedAtUtc'),
  updateType: z.enum(['normal', 'mandatory']),
  minCompatibleVersion: z.string().nullable().refine((v) => v === null || isValidSemVer(v), 'Invalid minCompatibleVersion'),
  deadlineUtc: z.string().nullable().refine((v) => v === null || !Number.isNaN(Date.parse(v)), 'Invalid deadlineUtc'),
  notes: z.object({
    ar: localizedNotesSchema,
    en: localizedNotesSchema,
  }),
  artifact: z.object({
    fileName: z.string().min(1),
    url: httpsUrlSchema,
    signature: z.string().min(16),
    sha256: z.string().regex(/^[0-9a-f]{64}$/i),
    sizeBytes: z.number().int().positive(),
  }),
});

export const productReleaseCatalogSchema = z.object({
  schemaVersion: z.literal(1),
  product: z.literal('fatora'),
  channel: z.enum(['stable', 'beta']),
  generatedAtUtc: z.string().refine((s) => !Number.isNaN(Date.parse(s)), 'Invalid generatedAtUtc'),
  supportUrl: httpsUrlSchema.nullable().optional().default(null),
  supportContact: z.string().nullable().optional().default(null).transform((v) => (v ? sanitizeReleaseText(v, 160) : null)),
  releases: z.array(releaseEntrySchema),
});

export function parseReleaseCatalog(raw: unknown): { ok: true; catalog: ProductReleaseCatalog } | { ok: false; errorCode: string } {
  const result = productReleaseCatalogSchema.safeParse(raw);
  if (!result.success) {
    return { ok: false, errorCode: 'invalid_release_catalog' };
  }
  return { ok: true, catalog: result.data };
}

export function selectPlatformRelease(
  catalog: ProductReleaseCatalog,
  target: { platform: ReleasePlatform; arch: ReleaseArch; channel: ReleaseChannel },
): ProductReleaseEntry | null {
  const candidates = catalog.releases
    .filter(
      (entry) =>
        entry.platform === target.platform &&
        entry.arch === target.arch &&
        entry.channel === target.channel &&
        entry.status === 'available',
    )
    .sort((a, b) => compareSemVer(b.version, a.version));
  return candidates[0] ?? null;
}

export type UpdatePolicyDecision =
  | {
      kind: 'up_to_date';
      currentVersion: string;
      latestRelease: ProductReleaseEntry | null;
      supportUrl: string | null;
      supportContact: string | null;
    }
  | {
      kind: 'update_available';
      currentVersion: string;
      release: ProductReleaseEntry;
      urgency: 'normal' | 'mandatory_grace';
      deadlineUtc: string | null;
      supportUrl: string | null;
      supportContact: string | null;
    }
  | {
      kind: 'mandatory_enforced';
      currentVersion: string;
      release: ProductReleaseEntry;
      deadlineUtc: string;
      supportUrl: string | null;
      supportContact: string | null;
    }
  | {
      kind: 'invalid_catalog';
      errorCode: string;
    };

export function evaluateUpdatePolicy(params: {
  currentVersion: string;
  rawCatalog: unknown;
  serverNowUtc?: string | Date | null;
  platform: ReleasePlatform;
  arch: ReleaseArch;
  channel: ReleaseChannel;
}): UpdatePolicyDecision {
  if (!isValidSemVer(params.currentVersion)) {
    return { kind: 'invalid_catalog', errorCode: 'invalid_current_version' };
  }
  const parsed = parseReleaseCatalog(params.rawCatalog);
  if (!parsed.ok) {
    return { kind: 'invalid_catalog', errorCode: parsed.errorCode };
  }
  const catalog = parsed.catalog;
  if (catalog.channel !== params.channel) {
    return { kind: 'invalid_catalog', errorCode: 'channel_mismatch' };
  }

  const release = selectPlatformRelease(catalog, {
    platform: params.platform,
    arch: params.arch,
    channel: params.channel,
  });

  if (!release || compareSemVer(release.version, params.currentVersion) <= 0) {
    return {
      kind: 'up_to_date',
      currentVersion: params.currentVersion,
      latestRelease: release,
      supportUrl: catalog.supportUrl ?? null,
      supportContact: catalog.supportContact ?? null,
    };
  }

  const isMandatoryTarget =
    release.updateType === 'mandatory' &&
    release.minCompatibleVersion !== null &&
    compareSemVer(params.currentVersion, release.minCompatibleVersion) < 0 &&
    release.deadlineUtc !== null;

  if (isMandatoryTarget && release.deadlineUtc) {
    const nowMs = params.serverNowUtc ? new Date(params.serverNowUtc).getTime() : Date.now();
    const deadlineMs = Date.parse(release.deadlineUtc);
    if (Number.isFinite(nowMs) && Number.isFinite(deadlineMs) && nowMs >= deadlineMs) {
      return {
        kind: 'mandatory_enforced',
        currentVersion: params.currentVersion,
        release,
        deadlineUtc: release.deadlineUtc,
        supportUrl: catalog.supportUrl ?? null,
        supportContact: catalog.supportContact ?? null,
      };
    }
    return {
      kind: 'update_available',
      currentVersion: params.currentVersion,
      release,
      urgency: 'mandatory_grace',
      deadlineUtc: release.deadlineUtc,
      supportUrl: catalog.supportUrl ?? null,
      supportContact: catalog.supportContact ?? null,
    };
  }

  return {
    kind: 'update_available',
    currentVersion: params.currentVersion,
    release,
    urgency: 'normal',
    deadlineUtc: null,
    supportUrl: catalog.supportUrl ?? null,
    supportContact: catalog.supportContact ?? null,
  };
}
