import { describe, it, expect, vi } from 'vitest';
import { sha256 } from 'js-sha256';
import { getDefaultInvoiceDesign } from '@/db';
import type { InvoiceShare, SaleInvoice } from '@/types';
import { newShareUrl, sendCopy, shareEnabled, publishPending } from './invoiceShare';

const store = vi.hoisted(() => new Map());
vi.mock('@/db/idb', () => ({
  idbGet: async (k: string) => store.get(k),
  idbDelete: async (k: string) => store.delete(k),
  idbKeysWithPrefix: async (prefix: string) => [...store.keys()].filter((k) => k.startsWith(prefix)),
}));
vi.mock('@/services/supabase', () => ({
  supabase: { auth: { getSession: async () => ({ data: { session: { access_token: 'test' } } }) } },
}));

describe('T27 customer PDF', () => {
  it('requires explicit sharing, a visible QR and a universal header', () => {
    const design = getDefaultInvoiceDesign();
    expect(shareEnabled(design, true)).toBe(false);
    const enabled = { ...design, renderer: 'universal' as const, sharePostedSales: true, showQr: true };
    expect(shareEnabled(enabled, true)).toBe(true);
    expect(shareEnabled({ ...enabled, showQr: false }, true)).toBe(false);
    expect(shareEnabled({ ...enabled, renderer: 'spreadsheet' }, true)).toBe(false);
  });

  it('isolates equal numbers and resumes the same stored bytes after a lost response', async () => {
    const bytes = new TextEncoder().encode('%PDF-test');
    const share: InvoiceShare = {
      url: newShareUrl(),
      sha256: sha256(bytes),
      number: 'INV-001',
      isRTL: true,
      version: 1,
    };
    const other = { ...share, url: newShareUrl() };
    expect(other.url).not.toBe(share.url);
    expect(share.url).not.toContain(share.number);
    const sale = { id: 'a', lifecycleStatus: 'posted', pdfShare: share } as SaleInvoice;
    store.set('pending-pdf:A:' + share.url, true);
    store.set('invoice-pdf:A:' + share.url, { bytes });
    const upload = vi.fn().mockRejectedValueOnce(Error('offline')).mockResolvedValue(new Response(share.sha256));
    vi.stubGlobal('fetch', upload);
    vi.stubGlobal('window', new EventTarget());
    try {
      await publishPending([sale], 'B', () => true);
      await publishPending([sale], 'A', () => false);
      await publishPending(
        [
          { ...sale, pdfShare: other },
          { ...sale, lifecycleStatus: 'reversed' },
        ],
        'A',
        () => true,
      );
      expect(upload).not.toHaveBeenCalled();
      for (let i = 0; i < 3; i++) await publishPending([sale], 'A', () => true);
      expect(upload.mock.calls.map((c) => c[0])).toEqual([share.url, share.url]);
      expect(store.has('pending-pdf:A:' + share.url)).toBe(false);
      await expect(sendCopy(other, { bytes: new Uint8Array() }, upload)).rejects.toThrow('mismatch');
      await expect(sendCopy(other, { bytes }, async () => new Response('wrong'))).rejects.toThrow('Unconfirmed');
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
