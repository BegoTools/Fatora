import type { ReactNode } from 'react';
import { cn } from '@/lib/utils';

interface StatCardProps {
  title: string;
  value: ReactNode;
  icon: ReactNode;
  iconTone?: 'primary' | 'success' | 'warning' | 'error' | 'neutral';
  meta?: ReactNode;
  footer?: ReactNode;
  onClick?: () => void;
  className?: string;
  testId?: string;
  kpiTarget?: string;
}

const iconToneClasses: Record<NonNullable<StatCardProps['iconTone']>, string> = {
  primary: 'bg-surface-container-low text-primary',
  success: 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300',
  warning: 'bg-amber-500/15 text-amber-700 dark:text-amber-300',
  error: 'bg-error-container text-on-error-container',
  neutral: 'bg-surface-container-low text-on-surface-variant',
};

/** Standardized KPI summary card matching Fatora tonal layer elevation. */
export function StatCard({
  title,
  value,
  icon,
  iconTone = 'primary',
  meta,
  footer,
  onClick,
  className,
  testId,
  kpiTarget,
}: StatCardProps) {
  const interactive = Boolean(onClick);
  const Comp = interactive ? 'button' : 'article';
  return (
    <Comp
      type={interactive ? 'button' : undefined}
      onClick={onClick}
      data-testid={testId}
      data-kpi-target={kpiTarget}
      className={cn(
        'h-full w-full text-start bg-card border border-border rounded-xl p-5 shadow-xs flex flex-col justify-between gap-2.5',
        interactive && 'hover:border-primary/40 hover:bg-surface-container-low transition-colors cursor-pointer',
        className,
      )}
    >
      <div className="flex items-center justify-between gap-3 w-full">
        <span className="text-sm font-medium text-muted-foreground min-w-0 leading-snug">{title}</span>
        <span
          className={cn(
            'inline-flex items-center justify-center w-9 h-9 rounded-[10px] shrink-0',
            iconToneClasses[iconTone],
          )}
          aria-hidden="true"
        >
          {icon}
        </span>
      </div>
      <div className="flex flex-wrap items-baseline justify-between gap-x-2 gap-y-1 w-full min-w-0">
        <div className="font-headline text-xl xl:text-2xl font-bold text-foreground tabular-nums max-w-full leading-tight">
          {value}
        </div>
        {meta && <div className="text-xs font-medium tabular-nums max-w-full">{meta}</div>}
      </div>
      {footer && <div className="text-xs text-muted-foreground w-full">{footer}</div>}
    </Comp>
  );
}
