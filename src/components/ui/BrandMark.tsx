import { useTranslation } from 'react-i18next';
import logoUrl from '@/assets/logo.png';
import { cn } from '@/lib/utils';

export type BrandMarkVariant = 'app-badge' | 'sidebar-footer' | 'compact';

interface BrandMarkProps {
  variant?: BrandMarkVariant;
  className?: string;
  label?: string;
}

/** Official Fatora ERP brand mark keeping crisp white padding across light and dark themes. */
export function BrandMark({ variant = 'app-badge', className, label }: BrandMarkProps) {
  const { t } = useTranslation();
  const poweredByLabel = label ?? t('app.poweredBy');

  if (variant === 'compact') {
    return (
      <div
        className={cn(
          'w-8 h-8 rounded-[8px] bg-white border border-outline-variant/70 p-1 flex items-center justify-center shrink-0 shadow-xs',
          className,
        )}
        title={poweredByLabel}
      >
        <img
          src={logoUrl}
          alt={t('app.name')}
          className="w-full h-full object-contain select-none"
          draggable={false}
        />
      </div>
    );
  }

  if (variant === 'sidebar-footer') {
    return (
      <div className={cn('flex items-center gap-2 min-w-0', className)}>
        <span className="w-6 h-6 rounded-[6px] bg-white border border-outline-variant/60 p-0.5 flex items-center justify-center shrink-0">
          <img
            src={logoUrl}
            alt={t('app.name')}
            className="w-full h-full object-contain select-none"
            draggable={false}
          />
        </span>
        <span className="text-xs text-muted-foreground truncate">{poweredByLabel}</span>
      </div>
    );
  }

  return (
    <div
      className={cn(
        'w-20 h-20 rounded-[18px] bg-white border border-outline-variant/80 p-2.5 flex items-center justify-center shadow-md shrink-0',
        className,
      )}
    >
      <img
        src={logoUrl}
        alt={t('app.name')}
        className="w-full h-full object-contain select-none"
        draggable={false}
      />
    </div>
  );
}
