/**
 * Hardware-neutral POS device adapters.
 *
 * This module deliberately has no WebUSB, serial, Tauri, or browser side
 * effects.  A desktop integration can provide the small driver interfaces
 * below, while the sale flow gets deterministic status and idempotency rules.
 * In particular, print and drawer commands are never retried automatically.
 */

export type PosDeviceKind = 'barcodeScanner' | 'scale' | 'printer' | 'cashDrawer';
export type PosConnectionState = 'disconnected' | 'connecting' | 'connected' | 'error';
export type PosDeviceErrorCode = 'DISCONNECTED' | 'TIMEOUT' | 'INVALID_INPUT' | 'DEVICE_ERROR';

export interface PosDeviceStatus {
  kind: PosDeviceKind;
  state: PosConnectionState;
  changedAt: string;
  lastError: PosDeviceErrorCode | null;
}

export type PosResult<T> =
  | { ok: true; value: T; duplicate: boolean }
  | { ok: false; code: PosDeviceErrorCode; message: string; duplicate: boolean };

type PosFailure = Extract<PosResult<never>, { ok: false }>;

export interface BarcodeReading {
  raw: string;
  value: string;
  symbology: 'ean' | 'upc' | 'code128';
}

export interface WeightReading {
  kilograms: number;
  capturedAt: string;
}

export interface PosDeviceDrivers {
  connect?: (kind: PosDeviceKind) => Promise<void>;
  disconnect?: (kind: PosDeviceKind) => Promise<void>;
  readBarcode?: () => Promise<string>;
  readWeight?: () => Promise<number>;
  print?: (document: string) => Promise<void>;
  openCashDrawer?: () => Promise<void>;
}

export interface PosDeviceHubOptions {
  drivers?: PosDeviceDrivers;
  timeoutMs?: number;
  now?: () => Date;
}

const DEFAULT_TIMEOUT_MS = 3_000;
const SENSITIVE_OPERATION_CACHE_LIMIT = 200;

function error(code: PosDeviceErrorCode, message: string, duplicate = false): PosFailure {
  return { ok: false, code, message, duplicate };
}

function success<T>(value: T, duplicate = false): PosResult<T> {
  return { ok: true, value, duplicate };
}

function stringifyError(reason: unknown): string {
  return reason instanceof Error && reason.message.trim() ? reason.message : 'Device command failed.';
}

function withTimeout<T>(operation: Promise<T>, timeoutMs: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('__POS_DEVICE_TIMEOUT__')), timeoutMs);
    operation.then(
      (value) => { clearTimeout(timer); resolve(value); },
      (reason: unknown) => { clearTimeout(timer); reject(reason); },
    );
  });
}

/** Parses common retail EAN/UPC and Code 128 scanner payloads without altering them. */
export function parseBarcodeInput(raw: string): PosResult<BarcodeReading> {
  const value = raw.trim();
  if (!value || value.length > 64 || Array.from(value).some((character) => {
    const point = character.codePointAt(0)!;
    return point < 32 || point === 127;
  })) {
    return error('INVALID_INPUT', 'Barcode must be 1–64 printable characters.');
  }
  if (/^\d{13,14}$/.test(value)) return success({ raw, value, symbology: 'ean' });
  if (/^\d{12}$/.test(value)) return success({ raw, value, symbology: 'upc' });
  if (/^[A-Za-z0-9][A-Za-z0-9._:/+-]{0,63}$/.test(value)) return success({ raw, value, symbology: 'code128' });
  return error('INVALID_INPUT', 'Barcode contains unsupported characters or length.');
}

/** Validates a scale value in kilograms before it reaches an invoice. */
export function parseWeightKilograms(value: number, capturedAt = new Date().toISOString()): PosResult<WeightReading> {
  if (!Number.isFinite(value) || value <= 0 || value > 10_000 || Math.round(value * 1_000) !== value * 1_000) {
    return error('INVALID_INPUT', 'Weight must be a positive value up to 10,000 kg with at most 3 decimals.');
  }
  return success({ kilograms: value, capturedAt });
}

export class PosDeviceHub {
  private readonly drivers: PosDeviceDrivers;
  private readonly timeoutMs: number;
  private readonly now: () => Date;
  private readonly statuses: Record<PosDeviceKind, PosDeviceStatus>;
  private readonly sensitiveResults = new Map<string, PosResult<void>>();
  private readonly sensitiveInFlight = new Map<string, Promise<PosResult<void>>>();

  constructor(options: PosDeviceHubOptions = {}) {
    this.drivers = options.drivers ?? {};
    this.timeoutMs = Number.isFinite(options.timeoutMs) && options.timeoutMs! > 0 ? options.timeoutMs! : DEFAULT_TIMEOUT_MS;
    this.now = options.now ?? (() => new Date());
    this.statuses = Object.fromEntries((['barcodeScanner', 'scale', 'printer', 'cashDrawer'] as PosDeviceKind[]).map((kind) => [kind, this.status(kind, 'disconnected', null)])) as Record<PosDeviceKind, PosDeviceStatus>;
  }

  getStatus(kind: PosDeviceKind): PosDeviceStatus {
    return { ...this.statuses[kind] };
  }

  async connect(kind: PosDeviceKind): Promise<PosResult<void>> {
    this.statuses[kind] = this.status(kind, 'connecting', null);
    try {
      if (!this.hasDriverFor(kind)) {
        const result = error('DEVICE_ERROR', `${kind} driver is unavailable.`);
        this.statuses[kind] = this.status(kind, 'error', result.code);
        return result;
      }
      if (this.drivers.connect) await withTimeout(this.drivers.connect(kind), this.timeoutMs);
      this.statuses[kind] = this.status(kind, 'connected', null);
      return success(undefined);
    } catch (reason) {
      const result = this.failureFrom(reason);
      this.statuses[kind] = this.status(kind, 'error', result.code);
      return result;
    }
  }

  async disconnect(kind: PosDeviceKind): Promise<PosResult<void>> {
    try {
      if (this.drivers.disconnect) await withTimeout(this.drivers.disconnect(kind), this.timeoutMs);
      this.statuses[kind] = this.status(kind, 'disconnected', null);
      return success(undefined);
    } catch (reason) {
      const result = this.failureFrom(reason);
      this.statuses[kind] = this.status(kind, 'error', result.code);
      return result;
    }
  }

  async scanBarcode(): Promise<PosResult<BarcodeReading>> {
    return this.read('barcodeScanner', this.drivers.readBarcode, (raw) => parseBarcodeInput(raw));
  }

  async readWeight(): Promise<PosResult<WeightReading>> {
    return this.read('scale', this.drivers.readWeight, (weight) => parseWeightKilograms(weight, this.now().toISOString()));
  }

  print(operationId: string, document: string): Promise<PosResult<void>> {
    if (!document.trim()) return Promise.resolve(error('INVALID_INPUT', 'Print document cannot be empty.'));
    return this.sensitive('printer', operationId, this.drivers.print ? () => this.drivers.print!(document) : undefined);
  }

  openCashDrawer(operationId: string): Promise<PosResult<void>> {
    return this.sensitive('cashDrawer', operationId, this.drivers.openCashDrawer);
  }

  private async read<T, R>(kind: PosDeviceKind, command: (() => Promise<T>) | undefined, parse: (value: T) => PosResult<R>): Promise<PosResult<R>> {
    if (this.statuses[kind].state !== 'connected') return error('DISCONNECTED', `${kind} is not connected.`);
    if (!command) return error('DEVICE_ERROR', `${kind} driver is unavailable.`);
    try {
      const result = parse(await withTimeout(command(), this.timeoutMs));
      if (!result.ok) this.statuses[kind] = this.status(kind, 'error', result.code);
      return result;
    } catch (reason) {
      const result = this.failureFrom(reason);
      this.statuses[kind] = this.status(kind, result.code === 'TIMEOUT' ? 'connected' : 'error', result.code);
      return result;
    }
  }

  private sensitive(kind: 'printer' | 'cashDrawer', operationId: string, command: (() => Promise<void>) | undefined): Promise<PosResult<void>> {
    if (!operationId.trim()) return Promise.resolve(error('INVALID_INPUT', 'A non-empty operation id is required.'));
    const cacheKey = `${kind}:${operationId}`;
    const previous = this.sensitiveResults.get(cacheKey);
    if (previous) return Promise.resolve({ ...previous, duplicate: true });
    const pending = this.sensitiveInFlight.get(cacheKey);
    if (pending) return pending.then((result) => ({ ...result, duplicate: true }));
    if (this.statuses[kind].state !== 'connected') return Promise.resolve(error('DISCONNECTED', `${kind} is not connected.`));
    if (!command) return Promise.resolve(error('DEVICE_ERROR', `${kind} driver is unavailable.`));
    const operation = this.executeSensitive(kind, command);
    this.sensitiveInFlight.set(cacheKey, operation);
    void operation.then((result) => this.cacheSensitive(cacheKey, result)).finally(() => this.sensitiveInFlight.delete(cacheKey));
    return operation;
  }

  private async executeSensitive(kind: 'printer' | 'cashDrawer', command: () => Promise<void>): Promise<PosResult<void>> {
    let result: PosResult<void>;
    try {
      await withTimeout(command(), this.timeoutMs);
      result = success(undefined);
    } catch (reason) {
      result = this.failureFrom(reason);
      this.statuses[kind] = this.status(kind, result.code === 'TIMEOUT' ? 'connected' : 'error', result.code);
    }
    return result;
  }

  private cacheSensitive(key: string, result: PosResult<void>): void {
    this.sensitiveResults.set(key, result);
    if (this.sensitiveResults.size > SENSITIVE_OPERATION_CACHE_LIMIT) this.sensitiveResults.delete(this.sensitiveResults.keys().next().value!);
  }

  private status(kind: PosDeviceKind, state: PosConnectionState, lastError: PosDeviceErrorCode | null): PosDeviceStatus {
    return { kind, state, changedAt: this.now().toISOString(), lastError };
  }

  private hasDriverFor(kind: PosDeviceKind): boolean {
    switch (kind) {
      case 'barcodeScanner': return Boolean(this.drivers.readBarcode);
      case 'scale': return Boolean(this.drivers.readWeight);
      case 'printer': return Boolean(this.drivers.print);
      case 'cashDrawer': return Boolean(this.drivers.openCashDrawer);
    }
  }

  private failureFrom(reason: unknown): PosFailure {
    return stringifyError(reason) === '__POS_DEVICE_TIMEOUT__'
      ? error('TIMEOUT', 'Device command timed out; it was not retried.')
      : error('DEVICE_ERROR', stringifyError(reason));
  }
}
