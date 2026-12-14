interface POSShortcutGuideProps {
  isRTL: boolean;
}

export function POSShortcutGuide({ isRTL }: POSShortcutGuideProps) {
  const shortcuts = [
    ['F2', isRTL ? 'بحث عن صنف' : 'Find a product'],
    ['F4', isRTL ? 'الانتقال إلى المدفوع' : 'Focus amount paid'],
    ['F8', isRTL ? 'تعليق الفاتورة محليًا' : 'Suspend sale locally'],
    ['F9', isRTL ? 'إنهاء البيع' : 'Complete sale'],
  ];
  return (
    <details
      className="rounded-[10px] border border-border bg-surface-container-low px-3 py-2 text-xs text-muted-foreground"
      data-testid="pos-shortcuts"
    >
      <summary className="cursor-pointer font-medium hover:text-foreground select-none">
        {isRTL ? 'اختصارات الكاشير' : 'Cashier shortcuts'}
      </summary>
      <ul className="mt-2 flex flex-wrap gap-x-4 gap-y-1.5" dir={isRTL ? 'rtl' : 'ltr'}>
        {shortcuts.map(([key, label]) => (
          <li key={key} className="inline-flex items-center gap-1.5">
            <kbd className="rounded border border-border bg-card px-1.5 py-0.5 font-mono text-[11px] font-semibold text-foreground shadow-xs">
              {key}
            </kbd>
            <span>{label}</span>
          </li>
        ))}
      </ul>
    </details>
  );
}
