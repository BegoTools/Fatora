import { flushDurableLocalState } from '@/db/fileStore';

export interface PreUpdateWorkStatus {
  hasOpenWork: boolean;
  hasActiveCart: boolean;
  hasUnsavedForm: boolean;
  hasPendingCollection: boolean;
  checkoutBusy: boolean;
  summaryKey?: string;
}

export interface PreUpdateWorkProvider {
  inspect: () => PreUpdateWorkStatus;
  saveDraft: () => Promise<{ ok: true; savedDraftId?: string } | { ok: false; errorCode: string }>;
}

const workProviders = new Map<string, PreUpdateWorkProvider>();

export function registerPreUpdateWorkProvider(id: string, provider: PreUpdateWorkProvider): () => void {
  workProviders.set(id, provider);
  return () => {
    if (workProviders.get(id) === provider) {
      workProviders.delete(id);
    }
  };
}

export function inspectPreUpdateWork(): PreUpdateWorkStatus {
  let hasOpenWork = false;
  let hasActiveCart = false;
  let hasUnsavedForm = false;
  let hasPendingCollection = false;
  let checkoutBusy = false;
  let summaryKey: string | undefined;

  for (const provider of workProviders.values()) {
    const status = provider.inspect();
    if (status.hasOpenWork) hasOpenWork = true;
    if (status.hasActiveCart) hasActiveCart = true;
    if (status.hasUnsavedForm) hasUnsavedForm = true;
    if (status.hasPendingCollection) hasPendingCollection = true;
    if (status.checkoutBusy) checkoutBusy = true;
    if (!summaryKey && status.summaryKey) summaryKey = status.summaryKey;
  }

  return {
    hasOpenWork,
    hasActiveCart,
    hasUnsavedForm,
    hasPendingCollection,
    checkoutBusy,
    summaryKey,
  };
}

export interface SafetyGateDependencies {
  flushAppState?: () => Promise<{ ok: true; pendingCloudSync: boolean; verifiedAt: string } | { ok: false; errorCode: string }>;
  saveWorkDrafts?: () => Promise<{ ok: true; savedDraftIds: string[] } | { ok: false; errorCode: string }>;
}

export type SafetyGateResult =
  | { ok: true; savedDraftIds: string[]; pendingCloudSync: boolean; verifiedAt: string }
  | { ok: false; stage: 'checkout_busy' | 'draft_save' | 'durable_state'; errorCode: string };

export async function defaultSaveWorkDrafts(): Promise<
  { ok: true; savedDraftIds: string[] } | { ok: false; errorCode: string }
> {
  const savedDraftIds: string[] = [];
  for (const provider of workProviders.values()) {
    const status = provider.inspect();
    if (!status.hasOpenWork) continue;
    const saved = await provider.saveDraft();
    if (!saved.ok) {
      return { ok: false, errorCode: saved.errorCode };
    }
    if (saved.savedDraftId) savedDraftIds.push(saved.savedDraftId);
  }
  return { ok: true, savedDraftIds };
}

export async function runPreUpdateSafetyGate(deps: SafetyGateDependencies = {}): Promise<SafetyGateResult> {
  const inspection = inspectPreUpdateWork();
  if (inspection.checkoutBusy) {
    return { ok: false, stage: 'checkout_busy', errorCode: 'checkout_in_progress' };
  }

  const saveDraftsFn = deps.saveWorkDrafts ?? defaultSaveWorkDrafts;
  const draftResult = await saveDraftsFn();
  if (!draftResult.ok) {
    return { ok: false, stage: 'draft_save', errorCode: draftResult.errorCode };
  }

  const flushFn = deps.flushAppState ?? (() => flushDurableLocalState());
  const stateResult = await flushFn();
  if (!stateResult.ok) {
    return { ok: false, stage: 'durable_state', errorCode: stateResult.errorCode };
  }

  return {
    ok: true,
    savedDraftIds: draftResult.savedDraftIds,
    pendingCloudSync: stateResult.pendingCloudSync,
    verifiedAt: stateResult.verifiedAt,
  };
}
