export type ThemeMode = 'light' | 'dark';

const STORAGE_THEME_KEY = 'theme';
const STORAGE_LANG_KEY = 'i18nextLng';

/** Resolve document reading direction from language code or stored i18next preference. */
export function resolveLanguage(explicitLang?: string): string {
  if (explicitLang && explicitLang.trim()) {
    return explicitLang.trim();
  }
  if (typeof window !== 'undefined') {
    try {
      const saved = window.localStorage.getItem(STORAGE_LANG_KEY);
      if (saved && saved.trim()) return saved.trim();
    } catch {
      /* ignore storage errors */
    }
    if (typeof navigator !== 'undefined' && navigator.language) {
      return navigator.language;
    }
  }
  return 'en';
}

/** Apply dir (rtl/ltr) and lang attributes to document.documentElement synchronously. */
export function applyDocumentDirection(lang?: string): 'rtl' | 'ltr' {
  const resolved = resolveLanguage(lang).toLowerCase();
  const isRtl = resolved === 'ar' || resolved.startsWith('ar-');
  const dir = isRtl ? 'rtl' : 'ltr';
  if (typeof document !== 'undefined') {
    document.documentElement.dir = dir;
    document.documentElement.lang = isRtl ? 'ar' : 'en';
  }
  return dir;
}

/** Read saved theme preference or fallback to system prefers-color-scheme. */
export function getSavedTheme(): ThemeMode {
  if (typeof window === 'undefined') return 'light';
  try {
    const saved = window.localStorage.getItem(STORAGE_THEME_KEY);
    if (saved === 'dark' || saved === 'light') return saved;
  } catch {
    /* ignore storage errors */
  }
  if (typeof window.matchMedia === 'function' && window.matchMedia('(prefers-color-scheme: dark)').matches) {
    return 'dark';
  }
  return 'light';
}

/** Apply light/dark class on <html> and update meta theme-color without inline scripts. */
export function applyTheme(mode: ThemeMode, persist = false): ThemeMode {
  if (typeof document !== 'undefined') {
    if (mode === 'dark') {
      document.documentElement.classList.add('dark');
    } else {
      document.documentElement.classList.remove('dark');
    }
    const metaTheme = document.querySelector('meta[name="theme-color"]');
    if (metaTheme) {
      metaTheme.setAttribute('content', mode === 'dark' ? '#111319' : '#00377D');
    }
  }
  if (persist && typeof window !== 'undefined') {
    try {
      window.localStorage.setItem(STORAGE_THEME_KEY, mode);
    } catch {
      /* ignore storage errors */
    }
  }
  return mode;
}

/** Initialize direction, lang, and theme before React mounts to prevent flicker. */
export function bootstrapDocumentPreferences(): { dir: 'rtl' | 'ltr'; theme: ThemeMode } {
  const dir = applyDocumentDirection();
  const theme = applyTheme(getSavedTheme(), false);
  return { dir, theme };
}
