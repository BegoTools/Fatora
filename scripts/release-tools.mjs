import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const SEMVER_RE = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?(?:\+([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?$/;

export const ALLOWED_ARTIFACT_PATTERNS = [
  /^Fatora_\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?_x64-setup\.exe$/,
  /^Fatora_\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?_x64-setup\.exe\.sig$/,
  /^latest\.json$/,
  /^catalog\.json$/,
  /^release-record\.json$/,
  /^releases-log\.json$/,
];

export function parseSemVer(version) {
  if (typeof version !== 'string') throw new Error('Version must be a string');
  const clean = version.trim().replace(/^v/, '');
  const match = SEMVER_RE.exec(clean);
  if (!match) throw new Error(`Invalid SemVer version: "${version}"`);
  return {
    raw: clean,
    major: Number(match[1]),
    minor: Number(match[2]),
    patch: Number(match[3]),
    prerelease: match[4] ? match[4].split('.') : [],
  };
}

function comparePreParts(aParts, bParts) {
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

export function compareSemVer(a, b) {
  const pa = parseSemVer(a);
  const pb = parseSemVer(b);
  if (pa.major !== pb.major) return pa.major > pb.major ? 1 : -1;
  if (pa.minor !== pb.minor) return pa.minor > pb.minor ? 1 : -1;
  if (pa.patch !== pb.patch) return pa.patch > pb.patch ? 1 : -1;
  return comparePreParts(pa.prerelease, pb.prerelease);
}

export async function verifyVersionConsistency({ rootDir, expectedVersion }) {
  const parsedExpected = parseSemVer(expectedVersion).raw;
  const pkg = JSON.parse(await fs.readFile(path.join(rootDir, 'package.json'), 'utf8'));
  const tauriConf = JSON.parse(await fs.readFile(path.join(rootDir, 'src-tauri', 'tauri.conf.json'), 'utf8'));
  const pkgVersion = parseSemVer(pkg.version).raw;
  const tauriVersion = parseSemVer(tauriConf.version).raw;

  if (pkgVersion !== parsedExpected) {
    throw new Error(`package.json version (${pkgVersion}) does not match expected release version (${parsedExpected})`);
  }
  if (tauriVersion !== parsedExpected) {
    throw new Error(`src-tauri/tauri.conf.json version (${tauriVersion}) does not match expected release version (${parsedExpected})`);
  }

  return {
    version: parsedExpected,
    packageVersion: pkgVersion,
    tauriVersion,
    identifier: tauriConf.identifier,
    productName: tauriConf.productName,
  };
}

export function filterAllowlistedArtifacts(files) {
  const allowed = [];
  const rejected = [];
  for (const filePath of files) {
    const base = path.basename(filePath);
    if (ALLOWED_ARTIFACT_PATTERNS.some((pattern) => pattern.test(base))) {
      allowed.push(filePath);
    } else {
      rejected.push(filePath);
    }
  }
  return { allowed, rejected };
}

function normalizeNotesSection(section, label) {
  if (!section || typeof section !== 'object') {
    throw new Error(`Missing release notes object for ${label}`);
  }
  const title = typeof section.title === 'string' ? section.title.trim() : '';
  const features = Array.isArray(section.features)
    ? section.features.map((item) => String(item).trim()).filter(Boolean)
    : [];
  const fixes = Array.isArray(section.fixes)
    ? section.fixes.map((item) => String(item).trim()).filter(Boolean)
    : [];
  if (!title) throw new Error(`Missing release title for ${label}`);
  if (features.length === 0 && fixes.length === 0) {
    throw new Error(`Release notes for ${label} must include at least one feature or fix`);
  }
  return { title, features, fixes };
}

export function assertHttpsUrl(url, label = 'URL') {
  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    throw new Error(`Invalid ${label}: "${url}"`);
  }
  if (parsed.protocol !== 'https:') {
    throw new Error(`${label} must use HTTPS: "${url}"`);
  }
  return parsed.toString();
}

export function buildReleaseCatalogAndTauriManifest(params) {
  const version = parseSemVer(params.version).raw;
  const commitSha = String(params.commitSha || '').trim();
  if (!/^[0-9a-f]{7,64}$/i.test(commitSha)) {
    throw new Error(`Invalid commit SHA: "${params.commitSha}"`);
  }
  const channel = params.channel === 'beta' ? 'beta' : 'stable';
  const updateType = params.updateType === 'mandatory' ? 'mandatory' : 'normal';
  const minCompatibleVersion = params.minCompatibleVersion ? parseSemVer(params.minCompatibleVersion).raw : null;
  const deadlineUtc = params.deadlineUtc ? new Date(params.deadlineUtc).toISOString() : null;
  if (params.deadlineUtc && Number.isNaN(Date.parse(params.deadlineUtc))) {
    throw new Error(`Invalid deadlineUtc: "${params.deadlineUtc}"`);
  }
  if (updateType === 'mandatory' && !minCompatibleVersion) {
    throw new Error('Mandatory updates require minCompatibleVersion');
  }
  if (updateType === 'mandatory' && !deadlineUtc) {
    throw new Error('Mandatory updates require deadlineUtc');
  }

  const downloadUrl = assertHttpsUrl(params.downloadUrl, 'downloadUrl');
  const supportUrl = params.supportUrl ? assertHttpsUrl(params.supportUrl, 'supportUrl') : null;
  const signature = String(params.signature || '').trim();
  if (!signature) throw new Error('Updater signature (.sig) cannot be empty');
  const sha256 = String(params.sha256 || '').trim().toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(sha256)) {
    throw new Error(`Invalid artifact SHA-256: "${params.sha256}"`);
  }
  const sizeBytes = Number(params.sizeBytes);
  if (!Number.isSafeInteger(sizeBytes) || sizeBytes <= 0) {
    throw new Error(`Invalid artifact sizeBytes: "${params.sizeBytes}"`);
  }

  const notesAr = normalizeNotesSection(params.notes?.ar, 'ar');
  const notesEn = normalizeNotesSection(params.notes?.en, 'en');
  const publishedAtUtc = params.publishedAtUtc ? new Date(params.publishedAtUtc).toISOString() : new Date().toISOString();

  const candidateRelease = {
    version,
    commitSha,
    platform: 'windows',
    arch: 'x86_64',
    channel,
    status: 'available',
    publishedAtUtc,
    updateType,
    minCompatibleVersion,
    deadlineUtc,
    notes: {
      ar: notesAr,
      en: notesEn,
    },
    artifact: {
      fileName: params.fileName || `Fatora_${version}_x64-setup.exe`,
      url: downloadUrl,
      signature,
      sha256,
      sizeBytes,
    },
  };

  const existingReleases = Array.isArray(params.existingCatalog?.releases)
    ? params.existingCatalog.releases.filter(
        (entry) =>
          !(
            entry.version === version &&
            entry.platform === 'windows' &&
            entry.arch === 'x86_64' &&
            entry.channel === channel
          ),
      )
    : [];

  const mergedReleases = [candidateRelease, ...existingReleases].sort((a, b) => compareSemVer(b.version, a.version));
  const activeRelease = mergedReleases.find(
    (entry) => entry.platform === 'windows' && entry.arch === 'x86_64' && entry.channel === channel && entry.status === 'available',
  );

  const catalog = {
    schemaVersion: 1,
    product: 'fatora',
    channel,
    generatedAtUtc: publishedAtUtc,
    supportUrl,
    supportContact: params.supportContact ? String(params.supportContact).trim() : null,
    releases: mergedReleases,
  };

  const tauriManifest = activeRelease
    ? {
        version: activeRelease.version,
        notes: `${activeRelease.notes.en.title} / ${activeRelease.notes.ar.title}`,
        pub_date: activeRelease.publishedAtUtc,
        platforms: {
          'windows-x86_64': {
            signature: activeRelease.artifact.signature,
            url: activeRelease.artifact.url,
          },
        },
      }
    : null;

  return {
    releaseRecord: candidateRelease,
    catalog,
    tauriManifest,
  };
}

export function evaluateIdempotentPublish({ existingRecord, candidateRecord }) {
  if (!existingRecord) {
    return { action: 'publish_new' };
  }
  const sameVersion = existingRecord.version === candidateRecord.version;
  const sameCommit = existingRecord.commitSha === candidateRecord.commitSha;
  const sameSha = existingRecord.artifact?.sha256 === candidateRecord.artifact?.sha256;
  const sameSize = existingRecord.artifact?.sizeBytes === candidateRecord.artifact?.sizeBytes;
  if (sameVersion && sameCommit && sameSha && sameSize) {
    return { action: 'confirm_existing' };
  }
  throw new Error(
    `Release ${candidateRecord.version} already exists with different build contents (existing sha256=${existingRecord.artifact?.sha256}, new sha256=${candidateRecord.artifact?.sha256}). Bump the version number for a new build.`,
  );
}

export function markVersionYanked({ catalog, version, channel }) {
  const targetVersion = parseSemVer(version).raw;
  const targetChannel = channel === 'beta' ? 'beta' : 'stable';
  let found = false;
  const nextReleases = (catalog?.releases || []).map((entry) => {
    if (entry.version === targetVersion && entry.channel === targetChannel) {
      found = true;
      return { ...entry, status: 'yanked', yankedAtUtc: new Date().toISOString() };
    }
    return entry;
  });
  if (!found) {
    throw new Error(`Version ${targetVersion} was not found in channel ${targetChannel}`);
  }
  const nextCatalog = {
    ...catalog,
    generatedAtUtc: new Date().toISOString(),
    releases: nextReleases,
  };
  const nextActive = nextReleases.find(
    (entry) => entry.platform === 'windows' && entry.arch === 'x86_64' && entry.channel === targetChannel && entry.status === 'available',
  );
  const nextTauriManifest = nextActive
    ? {
        version: nextActive.version,
        notes: `${nextActive.notes.en.title} / ${nextActive.notes.ar.title}`,
        pub_date: nextActive.publishedAtUtc,
        platforms: {
          'windows-x86_64': {
            signature: nextActive.artifact.signature,
            url: nextActive.artifact.url,
          },
        },
      }
    : null;
  return { catalog: nextCatalog, tauriManifest: nextTauriManifest };
}

export async function computeSha256File(filePath) {
  const buf = await fs.readFile(filePath);
  return {
    sha256: crypto.createHash('sha256').update(buf).digest('hex'),
    sizeBytes: buf.byteLength,
  };
}

export async function verifyPublicDownload({ url, expectedSha256, expectedSizeBytes, signatureUrl, expectedSignature }) {
  assertHttpsUrl(url, 'artifact URL');
  const res = await fetch(url);
  if (!res.ok) throw new Error(`Public download failed with HTTP ${res.status} for ${url}`);
  const arrayBuf = await res.arrayBuffer();
  const bytes = Buffer.from(arrayBuf);
  if (bytes.byteLength !== expectedSizeBytes) {
    throw new Error(`Downloaded size mismatch: expected ${expectedSizeBytes}, got ${bytes.byteLength}`);
  }
  const actualSha = crypto.createHash('sha256').update(bytes).digest('hex');
  if (actualSha !== expectedSha256.toLowerCase()) {
    throw new Error(`Downloaded SHA-256 mismatch: expected ${expectedSha256}, got ${actualSha}`);
  }
  if (signatureUrl && expectedSignature) {
    assertHttpsUrl(signatureUrl, 'signature URL');
    const sigRes = await fetch(signatureUrl);
    if (!sigRes.ok) throw new Error(`Signature download failed with HTTP ${sigRes.status}`);
    const sigText = (await sigRes.text()).trim();
    if (sigText !== expectedSignature.trim()) {
      throw new Error('Downloaded signature does not match local build signature');
    }
  }
  return { ok: true, sha256: actualSha, sizeBytes: bytes.byteLength };
}

function parseCliArgs(argv) {
  const args = {};
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (!token.startsWith('--')) continue;
    const key = token.slice(2);
    const next = argv[i + 1];
    if (next === undefined || next.startsWith('--')) {
      args[key] = true;
    } else {
      args[key] = next;
      i += 1;
    }
  }
  return args;
}

function splitNoteLines(raw) {
  return String(raw || '')
    .split(/\r?\n|\s*\|\s*/)
    .map((s) => s.trim())
    .filter(Boolean);
}

async function runCli() {
  const args = parseCliArgs(process.argv.slice(2));
  const rootDir = process.cwd();

  if (args['check-version']) {
    const expected = typeof args['check-version'] === 'string' ? args['check-version'] : args.version;
    const result = await verifyVersionConsistency({ rootDir, expectedVersion: expected });
    console.log(JSON.stringify(result, null, 2));
    return;
  }

  if (args['generate-manifests']) {
    const installerPath = path.resolve(rootDir, String(args.installer));
    const sigPath = path.resolve(rootDir, String(args.signature));
    const outDir = path.resolve(rootDir, String(args['out-dir'] || 'dist-release'));
    const { sha256, sizeBytes } = await computeSha256File(installerPath);
    const sigContent = (await fs.readFile(sigPath, 'utf8')).trim();

    let existingCatalog = null;
    if (args['existing-catalog']) {
      try {
        existingCatalog = JSON.parse(await fs.readFile(path.resolve(rootDir, String(args['existing-catalog'])), 'utf8'));
      } catch {
        existingCatalog = null;
      }
    }

    const built = buildReleaseCatalogAndTauriManifest({
      version: String(args.version),
      commitSha: String(args.commit),
      channel: String(args.channel || 'stable'),
      updateType: String(args['update-type'] || 'normal'),
      minCompatibleVersion: args['min-compatible-version'] ? String(args['min-compatible-version']) : null,
      deadlineUtc: args['deadline-utc'] ? String(args['deadline-utc']) : null,
      downloadUrl: String(args['download-url']),
      supportUrl: args['support-url'] ? String(args['support-url']) : null,
      supportContact: args['support-contact'] ? String(args['support-contact']) : null,
      fileName: path.basename(installerPath),
      signature: sigContent,
      sha256,
      sizeBytes,
      existingCatalog,
      notes: {
        ar: {
          title: String(args['title-ar'] || `إصدار ${args.version}`),
          features: splitNoteLines(args['features-ar']),
          fixes: splitNoteLines(args['fixes-ar']),
        },
        en: {
          title: String(args['title-en'] || `Release ${args.version}`),
          features: splitNoteLines(args['features-en']),
          fixes: splitNoteLines(args['fixes-en']),
        },
      },
    });

    await fs.mkdir(outDir, { recursive: true });
    await fs.writeFile(path.join(outDir, 'release-record.json'), JSON.stringify(built.releaseRecord, null, 2));
    await fs.writeFile(path.join(outDir, 'catalog.json'), JSON.stringify(built.catalog, null, 2));
    if (built.tauriManifest) {
      await fs.writeFile(path.join(outDir, 'latest.json'), JSON.stringify(built.tauriManifest, null, 2));
    }
    console.log(`Generated release manifests in ${outDir} (sha256=${sha256}, size=${sizeBytes})`);
    return;
  }

  if (args['verify-download']) {
    const result = await verifyPublicDownload({
      url: String(args.url),
      expectedSha256: String(args.sha256),
      expectedSizeBytes: Number(args.size),
      signatureUrl: args['signature-url'] ? String(args['signature-url']) : undefined,
      expectedSignature: args['expected-signature'] ? String(args['expected-signature']) : undefined,
    });
    console.log(JSON.stringify(result, null, 2));
    return;
  }

  if (args.yank) {
    const catalogPath = path.resolve(rootDir, String(args.catalog));
    const catalog = JSON.parse(await fs.readFile(catalogPath, 'utf8'));
    const yanked = markVersionYanked({
      catalog,
      version: String(args.version),
      channel: String(args.channel || 'stable'),
    });
    await fs.writeFile(catalogPath, JSON.stringify(yanked.catalog, null, 2));
    if (args['latest-out'] && yanked.tauriManifest) {
      await fs.writeFile(path.resolve(rootDir, String(args['latest-out'])), JSON.stringify(yanked.tauriManifest, null, 2));
    }
    console.log(`Marked ${args.version} as yanked in ${catalogPath}`);
    return;
  }

  // Default verification mode (`npm run release:verify`)
  const pkg = JSON.parse(await fs.readFile(path.join(rootDir, 'package.json'), 'utf8'));
  const consistency = await verifyVersionConsistency({ rootDir, expectedVersion: pkg.version });
  if (compareSemVer('1.10.0', '1.9.0') <= 0) {
    throw new Error('SemVer ordering failed for 1.10.0 > 1.9.0');
  }
  const allowCheck = filterAllowlistedArtifacts([
    `Fatora_${pkg.version}_x64-setup.exe`,
    `Fatora_${pkg.version}_x64-setup.exe.sig`,
    'latest.json',
    'catalog.json',
    'fatora-updater.key',
    '.env',
  ]);
  if (allowCheck.allowed.length !== 4 || allowCheck.rejected.length !== 2) {
    throw new Error('Artifact allowlist check failed');
  }
  console.log(`✓ release-tools verified for ${consistency.productName} v${consistency.version} (${consistency.identifier})`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  runCli().catch((err) => {
    console.error('❌ release-tools failed:', err instanceof Error ? err.message : err);
    process.exit(1);
  });
}
