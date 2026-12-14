import { describe, expect, it, beforeEach, afterEach } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import '../i18n';
import i18n from '../i18n';
import {
  applyDocumentDirection,
  applyTheme,
  bootstrapDocumentPreferences,
  getSavedTheme,
} from '@/lib/bootstrapTheme';
import { MODULE_ORDER } from '@/components/layout/Sidebar';
import { BrandMark } from '@/components/ui/BrandMark';
import { StatusBadge, type StatusTone } from '@/components/ui/StatusBadge';
import { StateFeedback, type FeedbackState } from '@/components/ui/StateFeedback';
import { CodeToken } from '@/components/ui/CodeToken';
import { PageHeader } from '@/components/ui/PageHeader';
import { StatCard } from '@/components/ui/StatCard';

function createMockBrowserEnv() {
  const store = new Map<string, string>();
  const classes = new Set<string>();
  const metaAttrs = new Map<string, string>();

  const mockDoc = {
    documentElement: {
      dir: 'ltr',
      lang: 'en',
      classList: {
        add: (cls: string) => classes.add(cls),
        remove: (cls: string) => classes.delete(cls),
        contains: (cls: string) => classes.has(cls),
      },
    },
    querySelector: (selector: string) =>
      selector === 'meta[name="theme-color"]'
        ? {
            setAttribute: (k: string, v: string) => metaAttrs.set(k, v),
            getAttribute: (k: string) => metaAttrs.get(k) ?? null,
          }
        : null,
  };

  const mockWindow = {
    localStorage: {
      getItem: (key: string) => store.get(key) ?? null,
      setItem: (key: string, val: string) => store.set(key, val),
      removeItem: (key: string) => store.delete(key),
    },
    matchMedia: () => ({ matches: false }),
  };

  return { store, classes, metaAttrs, mockDoc, mockWindow };
}

describe('Phase 05 — Brand Identity, Theme Bootstrap & Shared UI Components', () => {
  const origWindow = globalThis.window;
  const origDocument = globalThis.document;

  beforeEach(async () => {
    await i18n.changeLanguage('en');
  });

  afterEach(() => {
    Object.defineProperty(globalThis, 'window', { value: origWindow, configurable: true, writable: true });
    Object.defineProperty(globalThis, 'document', { value: origDocument, configurable: true, writable: true });
  });

  it('keeps the exact immutable moduleOrder required by §7.2', () => {
    expect(MODULE_ORDER).toEqual([
      'dashboard',
      'customers',
      'inventory',
      'purchases',
      'sales',
      'returns',
      'exchange',
      'expenses',
      'treasury',
      'reports',
      'hr',
      'settings',
    ]);
  });

  it('bootstraps document direction and light/dark theme cleanly without inline scripts', () => {
    const env = createMockBrowserEnv();
    Object.defineProperty(globalThis, 'window', { value: env.mockWindow, configurable: true, writable: true });
    Object.defineProperty(globalThis, 'document', { value: env.mockDoc, configurable: true, writable: true });

    expect(applyDocumentDirection('ar')).toBe('rtl');
    expect(env.mockDoc.documentElement.dir).toBe('rtl');
    expect(env.mockDoc.documentElement.lang).toBe('ar');

    expect(applyDocumentDirection('en')).toBe('ltr');
    expect(env.mockDoc.documentElement.dir).toBe('ltr');
    expect(env.mockDoc.documentElement.lang).toBe('en');

    applyTheme('dark', true);
    expect(env.classes.has('dark')).toBe(true);
    expect(env.metaAttrs.get('content')).toBe('#111319');
    expect(getSavedTheme()).toBe('dark');

    env.store.set('i18nextLng', 'ar');
    const booted = bootstrapDocumentPreferences();
    expect(booted).toEqual({ dir: 'rtl', theme: 'dark' });

    applyTheme('light', true);
    expect(env.classes.has('dark')).toBe(false);
    expect(env.metaAttrs.get('content')).toBe('#00377D');
  });

  it('renders BrandMark across all three variants with crisp white backing', async () => {
    const badgeHtml = renderToStaticMarkup(createElement(BrandMark, { variant: 'app-badge' }));
    expect(badgeHtml).toContain('bg-white');
    expect(badgeHtml).toContain('<img');

    const footerEn = renderToStaticMarkup(createElement(BrandMark, { variant: 'sidebar-footer' }));
    expect(footerEn).toContain('Powered by Fatora ERP');

    await i18n.changeLanguage('ar');
    const footerAr = renderToStaticMarkup(createElement(BrandMark, { variant: 'sidebar-footer' }));
    expect(footerAr).toContain('مدعوم من فاتورة ERP');

    const compactHtml = renderToStaticMarkup(createElement(BrandMark, { variant: 'compact' }));
    expect(compactHtml).toContain('w-8 h-8');
  });

  it('renders StatusBadge for all 8 semantic tones with visible text labels', () => {
    const tones: StatusTone[] = [
      'success',
      'warning',
      'error',
      'pending',
      'conflict',
      'offline',
      'readonly',
      'neutral',
    ];
    for (const tone of tones) {
      const html = renderToStaticMarkup(createElement(StatusBadge, { tone, label: `Label-${tone}` }));
      expect(html).toContain(`data-status-tone="${tone}"`);
      expect(html).toContain(`Label-${tone}`);
    }
  });

  it('renders StateFeedback for all 8 states including optional action button', () => {
    const states: FeedbackState[] = [
      'loading',
      'empty',
      'no-results',
      'error',
      'disabled',
      'readonly',
      'pending',
      'conflict',
    ];
    for (const state of states) {
      const html = renderToStaticMarkup(
        createElement(StateFeedback, {
          state,
          title: `Title-${state}`,
          description: `Desc-${state}`,
          actionLabel: 'Retry',
          onAction: () => undefined,
        }),
      );
      expect(html).toContain(`data-feedback-state="${state}"`);
      expect(html).toContain(`Title-${state}`);
      expect(html).toContain(`Desc-${state}`);
      expect(html).toContain('Retry');
    }
  });

  it('isolates BiDi codes with dir="ltr" and renders PageHeader & StatCard cleanly', () => {
    const codeHtml = renderToStaticMarkup(createElement(CodeToken, { children: 'INV-2026-0042' }));
    expect(codeHtml).toContain('<bdi dir="ltr"');
    expect(codeHtml).toContain('bidi-isolate');
    expect(codeHtml).toContain('INV-2026-0042');

    const headerHtml = renderToStaticMarkup(
      createElement(PageHeader, {
        title: 'لوحة التحكم',
        subtitle: 'ملخص اليوم',
        actions: createElement('button', { type: 'button' }, 'إجراء'),
      }),
    );
    expect(headerHtml).toContain('font-headline');
    expect(headerHtml).toContain('لوحة التحكم');
    expect(headerHtml).toContain('إجراء');

    const cardHtml = renderToStaticMarkup(
      createElement(StatCard, {
        title: 'صافي المبيعات',
        value: '14,250',
        icon: createElement('span', null, 'icon'),
        iconTone: 'success',
        footer: 'مقارنة بأمس',
      }),
    );
    expect(cardHtml).toContain('صافي المبيعات');
    expect(cardHtml).toContain('14,250');
    expect(cardHtml).toContain('tabular-nums');
  });
});
