import type { ReactNode } from 'react';
import { cn } from '@/lib/utils';

export type StatusTone =
  | 'success'
  | 'warning'
  | 'error'
  | 'pending'
  | 'conflict'
  | 'offline'
  | 'readonly'
  | 'neutral';

interface StatusBadgeProps {
  tone: StatusTone;
  label: string;
  icon?: ReactNode;
  pulse?: boolean;
  className?: string;
}

const toneClasses: Record<StatusTone, { pill: string; dot: string }> = {
  success: {
    pill: 'border-emerald-600/25 bg-emerald-500/12 text-emerald-800 dark:text-emerald-200 dark:border-emerald-400/30',
    dot: 'bg-emerald-600 dark:bg-emerald-400',
  },
  warning: {
    pill: 'border-amber-600/30 bg-amber-500/15 text-amber-900 dark:text-amber-200 dark:border-amber-400/30',
    dot: 'bg-amber-600 dark:bg-amber-400',
  },
  error: {
    pill: 'border-destructive/35 bg-destructive/12 text-destructive',
    dot: 'bg-destructive',
  },
  pending: {
    pill: 'border-primary/30 bg-primary/10 text-primary',
    dot: 'bg-primary',
  },
  conflict: {
    pill: 'border-amber-600/40 bg-amber-500/15 text-amber-900 dark:text-amber-200 dark:border-amber-400/40 font-semibold',
    dot: 'bg-amber-500',
  },
  offline: {
    pill: 'border-border bg-surface-container-low text-on-surface-variant',
    dot: 'bg-outline',
  },
  readonly: {
    pill: 'border-amber-600/30 bg-amber-500/12 text-amber-900 dark:text-amber-200',
    dot: 'bg-amber-500',
  },
  neutral: {
    pill: 'border-border bg-surface-container-low text-on-surface-variant',
    dot: 'bg-on-surface-variant',
  },
};

/** Accessible status pill combining text label with icon or dot indicator. */
export function StatusBadge({ tone, label, icon, pulse = false, className }: StatusBadgeProps) {
  const styles = toneClasses[tone];
  return (
    <span
      data-status-tone={tone}
      className={cn(
        'inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs font-medium whitespace-nowrap',
        styles.pill,
        className,
      )}
    >
      {icon ? (
        <span className="shrink-0 flex items-center" aria-hidden="true">
          {icon}
        </span>
      ) : (
        <span
          aria-hidden="true"
          className={cn('h-2 w-2 rounded-full shrink-0', styles.dot, pulse && 'animate-pulse')}
        />
      )}
      <span>{label}</span>
    </span>
  );
}
