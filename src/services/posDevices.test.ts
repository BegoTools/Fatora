import { describe, expect, it, vi } from 'vitest';
import { PosDeviceHub, parseBarcodeInput, parseWeightKilograms } from './posDevices';

describe('POS device adapters', () => {
  it('tracks connection and reports a disconnected scanner without invoking a driver', async () => {
    const readBarcode = vi.fn().mockResolvedValue('5012345678900');
    const hub = new PosDeviceHub({ drivers: { readBarcode } });
    await expect(hub.scanBarcode()).resolves.toMatchObject({ ok: false, code: 'DISCONNECTED' });
    expect(readBarcode).not.toHaveBeenCalled();
    await hub.connect('barcodeScanner');
    await expect(hub.scanBarcode()).resolves.toMatchObject({ ok: true, value: { value: '5012345678900', symbology: 'ean' } });
    await hub.disconnect('barcodeScanner');
    expect(hub.getStatus('barcodeScanner').state).toBe('disconnected');
  });

  it('does not claim a device is connected when its adapter has no device command', async () => {
    const hub = new PosDeviceHub({ drivers: { connect: vi.fn().mockResolvedValue(undefined) } });
    await expect(hub.connect('printer')).resolves.toMatchObject({ ok: false, code: 'DEVICE_ERROR' });
    expect(hub.getStatus('printer')).toMatchObject({ state: 'error', lastError: 'DEVICE_ERROR' });
  });

  it('validates standard and Code 128 barcode formats', () => {
    expect(parseBarcodeInput(' 5012345678900 ')).toMatchObject({ ok: true, value: { symbology: 'ean', value: '5012345678900' } });
    expect(parseBarcodeInput('SKU-01/RED')).toMatchObject({ ok: true, value: { symbology: 'code128' } });
    expect(parseBarcodeInput('bad barcode!')).toMatchObject({ ok: false, code: 'INVALID_INPUT' });
    expect(parseBarcodeInput('')).toMatchObject({ ok: false, code: 'INVALID_INPUT' });
  });

  it('validates scale readings and reports a timed-out scale command without retrying', async () => {
    expect(parseWeightKilograms(1.25)).toMatchObject({ ok: true, value: { kilograms: 1.25 } });
    expect(parseWeightKilograms(1.2345)).toMatchObject({ ok: false, code: 'INVALID_INPUT' });
    expect(parseWeightKilograms(0)).toMatchObject({ ok: false, code: 'INVALID_INPUT' });
    const readWeight = vi.fn(() => new Promise<number>(() => undefined));
    const hub = new PosDeviceHub({ drivers: { readWeight }, timeoutMs: 5 });
    await hub.connect('scale');
    await expect(hub.readWeight()).resolves.toMatchObject({ ok: false, code: 'TIMEOUT' });
    expect(readWeight).toHaveBeenCalledTimes(1);
    expect(hub.getStatus('scale')).toMatchObject({ state: 'connected', lastError: 'TIMEOUT' });
  });

  it('never prints a duplicate sensitive operation, including a failed command', async () => {
    const print = vi.fn().mockResolvedValue(undefined);
    const hub = new PosDeviceHub({ drivers: { print } });
    await hub.connect('printer');
    await expect(hub.print('sale-17', 'receipt')).resolves.toEqual({ ok: true, value: undefined, duplicate: false });
    await expect(hub.print('sale-17', 'receipt')).resolves.toEqual({ ok: true, value: undefined, duplicate: true });
    expect(print).toHaveBeenCalledTimes(1);

    const failedPrint = vi.fn().mockRejectedValue(new Error('paper jam'));
    const secondHub = new PosDeviceHub({ drivers: { print: failedPrint } });
    await secondHub.connect('printer');
    await expect(secondHub.print('sale-18', 'receipt')).resolves.toMatchObject({ ok: false, code: 'DEVICE_ERROR', duplicate: false });
    await expect(secondHub.print('sale-18', 'receipt')).resolves.toMatchObject({ ok: false, code: 'DEVICE_ERROR', duplicate: true });
    expect(failedPrint).toHaveBeenCalledTimes(1);
  });

  it('coalesces simultaneous print commands under the same idempotency key', async () => {
    let release!: () => void;
    const print = vi.fn(() => new Promise<void>((resolve) => { release = resolve; }));
    const hub = new PosDeviceHub({ drivers: { print } });
    await hub.connect('printer');
    const first = hub.print('sale-21', 'receipt');
    const duplicate = hub.print('sale-21', 'receipt');
    expect(print).toHaveBeenCalledTimes(1);
    release();
    await expect(first).resolves.toMatchObject({ ok: true, duplicate: false });
    await expect(duplicate).resolves.toMatchObject({ ok: true, duplicate: true });
  });

  it('opens the drawer once per idempotency key and keeps device errors explicit', async () => {
    const openCashDrawer = vi.fn().mockResolvedValue(undefined);
    const hub = new PosDeviceHub({ drivers: { openCashDrawer } });
    await hub.connect('cashDrawer');
    await expect(hub.openCashDrawer('sale-19')).resolves.toMatchObject({ ok: true, duplicate: false });
    await expect(hub.openCashDrawer('sale-19')).resolves.toMatchObject({ ok: true, duplicate: true });
    expect(openCashDrawer).toHaveBeenCalledTimes(1);
    await hub.disconnect('cashDrawer');
    await expect(hub.openCashDrawer('sale-20')).resolves.toMatchObject({ ok: false, code: 'DISCONNECTED' });
  });

  it('does not retry timed-out print or drawer commands, including concurrent duplicates', async () => {
    const print = vi.fn(() => new Promise<void>(() => undefined));
    const openCashDrawer = vi.fn(() => new Promise<void>(() => undefined));
    const hub = new PosDeviceHub({ drivers: { print, openCashDrawer }, timeoutMs: 5 });
    await hub.connect('printer');
    await hub.connect('cashDrawer');

    const printFirst = hub.print('sale-timeout-print', 'receipt');
    const printDuplicate = hub.print('sale-timeout-print', 'receipt');
    await expect(printFirst).resolves.toMatchObject({ ok: false, code: 'TIMEOUT', duplicate: false });
    await expect(printDuplicate).resolves.toMatchObject({ ok: false, code: 'TIMEOUT', duplicate: true });
    await expect(hub.print('sale-timeout-print', 'receipt')).resolves.toMatchObject({ ok: false, code: 'TIMEOUT', duplicate: true });
    expect(print).toHaveBeenCalledTimes(1);

    const drawerFirst = hub.openCashDrawer('sale-timeout-drawer');
    const drawerDuplicate = hub.openCashDrawer('sale-timeout-drawer');
    await expect(drawerFirst).resolves.toMatchObject({ ok: false, code: 'TIMEOUT', duplicate: false });
    await expect(drawerDuplicate).resolves.toMatchObject({ ok: false, code: 'TIMEOUT', duplicate: true });
    await expect(hub.openCashDrawer('sale-timeout-drawer')).resolves.toMatchObject({ ok: false, code: 'TIMEOUT', duplicate: true });
    expect(openCashDrawer).toHaveBeenCalledTimes(1);
  });
});
