import { idbDelete, idbGet, idbSet } from '@/db/idb';
import { compareSemVer, isValidSemVer } from '@/services/updateCatalog';

export const UPDATE_ATTEMPT_KEY = 'fatora.update.attempt.v1';

export interface InstallAttemptMarker {
  incidentRef: string;
  installId: string;
  fromVersion: string;
  targetVersion: string;
  channel: string;
  startedAtUtc: string;
}

export type FirstRunReconciliation =
  | { status: 'none' }
  | { status: 'verified'; attempt: InstallAttemptMarker }
  | { status: 'install_incomplete'; attempt: InstallAttemptMarker }
  | { status: 'first_run_failed'; attempt: InstallAttemptMarker };

function getStorage(): Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> | undefined {
  return typeof window !== 'undefined' ? window.localStorage : undefined;
}

function isValidAttempt(value: unknown): value is InstallAttemptMarker {
  if (!value || typeof value !== 'object') return false;
  const candidate = value as Partial<InstallAttemptMarker>;
  return (
    typeof candidate.incidentRef === 'string' &&
    candidate.incidentRef.length > 0 &&
    typeof candidate.installId === 'string' &&
    candidate.installId.length > 0 &&
    typeof candidate.fromVersion === 'string' &&
    typeof candidate.targetVersion === 'string' &&
    typeof candidate.startedAtUtc === 'string'
  );
}

export async function recordInstallAttempt(
  marker: InstallAttemptMarker,
  options?: {
    storage?: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;
    writeIdb?: (key: string, value: unknown, strict?: boolean) => Promise<void>;
  },
): Promise<void> {
  const storage = options?.storage ?? getStorage();
  const writeIdbFn = options?.writeIdb ?? idbSet;
  try {
    storage?.setItem(UPDATE_ATTEMPT_KEY, JSON.stringify(marker));
  } catch {
    /* keep going to IDB */
  }
  await writeIdbFn(UPDATE_ATTEMPT_KEY, marker, false).catch(() => {});
}

export async function readInstallAttempt(options?: {
  storage?: Pick<Storage, 'getItem'>;
  readIdb?: <T>(key: string, strict?: boolean) => Promise<T | null>;
}): Promise<InstallAttemptMarker | null> {
  const storage = options?.storage ?? getStorage();
  if (storage) {
    try {
      const raw = storage.getItem(UPDATE_ATTEMPT_KEY);
      if (raw) {
        const parsed: unknown = JSON.parse(raw);
        if (isValidAttempt(parsed)) return parsed;
      }
    } catch {
      /* fallback to IDB */
    }
  }

  const readIdbFn = options?.readIdb ?? idbGet;
  try {
    const fromIdb = await readIdbFn<InstallAttemptMarker>(UPDATE_ATTEMPT_KEY, false);
    if (isValidAttempt(fromIdb)) return fromIdb;
  } catch {
    /* ignore */
  }
  return null;
}

export async function clearInstallAttempt(options?: {
  storage?: Pick<Storage, 'removeItem'>;
  deleteIdb?: (key: string) => Promise<void>;
}): Promise<void> {
  const storage = options?.storage ?? getStorage();
  const deleteIdbFn = options?.deleteIdb ?? idbDelete;
  try {
    storage?.removeItem(UPDATE_ATTEMPT_KEY);
  } catch {
    /* ignore */
  }
  await deleteIdbFn(UPDATE_ATTEMPT_KEY).catch(() => {});
}

export async function reconcileFirstRun(params: {
  currentVersion: string;
  bootHealthy: boolean;
  storage?: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;
  readIdb?: <T>(key: string, strict?: boolean) => Promise<T | null>;
  deleteIdb?: (key: string) => Promise<void>;
}): Promise<FirstRunReconciliation> {
  const attempt = await readInstallAttempt({
    storage: params.storage,
    readIdb: params.readIdb,
  });
  if (!attempt) return { status: 'none' };

  if (!params.bootHealthy) {
    return { status: 'first_run_failed', attempt };
  }

  if (params.currentVersion === attempt.targetVersion) {
    await clearInstallAttempt({
      storage: params.storage,
      deleteIdb: params.deleteIdb,
    });
    return { status: 'verified', attempt };
  }

  if (
    isValidSemVer(params.currentVersion) &&
    isValidSemVer(attempt.targetVersion) &&
    compareSemVer(params.currentVersion, attempt.targetVersion) > 0
  ) {
    await clearInstallAttempt({
      storage: params.storage,
      deleteIdb: params.deleteIdb,
    });
    return { status: 'none' };
  }

  return { status: 'install_incomplete', attempt };
}
