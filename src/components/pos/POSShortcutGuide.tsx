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
    <details className="text-xs text-muted-foreground" data-testid="pos-shortcuts">
      <summary className="cursor-pointer hover:text-foreground">{isRTL ? 'اختصارات الكاشير' : 'Cashier shortcuts'}</summary>
      <ul className="mt-2 flex flex-wrap gap-x-4 gap-y-1" dir={isRTL ? 'rtl' : 'ltr'}>
        {shortcuts.map(([key, label]) => <li key={key}><kbd className="rounded border border-border bg-muted px-1 font-mono text-foreground">{key}</kbd> {label}</li>)}
      </ul>
    </details>
  );
}
