import { describe, expect, it } from 'vitest';
import {
  reconcileFirstRun,
  UPDATE_ATTEMPT_KEY,
  type InstallAttemptMarker,
} from './updateRecovery';

function createMemoryStorage(initial?: Record<string, string>) {
  const map = new Map<string, string>(Object.entries(initial ?? {}));
  return {
    map,
    getItem: (key: string) => map.get(key) ?? null,
    setItem: (key: string, value: string) => {
      map.set(key, value);
    },
    removeItem: (key: string) => {
      map.delete(key);
    },
  };
}

const sampleAttempt: InstallAttemptMarker = {
  incidentRef: 'FAT-UPD-J6G2050Y',
  installId: '29cd67dc-2656-4d40-86b4-97d0344238f4',
  fromVersion: '1.0.2',
  targetVersion: '1.0.3',
  channel: 'stable',
  startedAtUtc: '2026-12-03T19:00:00.000Z',
};

describe('reconcileFirstRun', () => {
  it('verifies and clears attempt when currentVersion equals targetVersion', async () => {
    const storage = createMemoryStorage({
      [UPDATE_ATTEMPT_KEY]: JSON.stringify(sampleAttempt),
    });
    let deletedFromIdb = false;

    const result = await reconcileFirstRun({
      currentVersion: '1.0.3',
      bootHealthy: true,
      storage,
      readIdb: async () => null,
      deleteIdb: async () => {
        deletedFromIdb = true;
      },
    });

    expect(result.status).toBe('verified');
    expect(storage.map.has(UPDATE_ATTEMPT_KEY)).toBe(false);
    expect(deletedFromIdb).toBe(true);
  });

  it('clears stale historical attempt and returns none when currentVersion > targetVersion', async () => {
    const storage = createMemoryStorage({
      [UPDATE_ATTEMPT_KEY]: JSON.stringify(sampleAttempt),
    });
    let deletedFromIdb = false;

    const result = await reconcileFirstRun({
      currentVersion: '1.0.5',
      bootHealthy: true,
      storage,
      readIdb: async () => null,
      deleteIdb: async () => {
        deletedFromIdb = true;
      },
    });

    expect(result.status).toBe('none');
    expect(storage.map.has(UPDATE_ATTEMPT_KEY)).toBe(false);
    expect(deletedFromIdb).toBe(true);
  });

  it('reports install_incomplete and retains attempt when currentVersion < targetVersion', async () => {
    const storage = createMemoryStorage({
      [UPDATE_ATTEMPT_KEY]: JSON.stringify(sampleAttempt),
    });
    let deletedFromIdb = false;

    const result = await reconcileFirstRun({
      currentVersion: '1.0.2',
      bootHealthy: true,
      storage,
      readIdb: async () => null,
      deleteIdb: async () => {
        deletedFromIdb = true;
      },
    });

    expect(result.status).toBe('install_incomplete');
    expect(storage.map.has(UPDATE_ATTEMPT_KEY)).toBe(true);
    expect(deletedFromIdb).toBe(false);
  });
});
