import type { ReactNode } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  Ban,
  Clock,
  Inbox,
  Loader2,
  Lock,
  SearchX,
} from 'lucide-react';
import { Button } from './button';
import { cn } from '@/lib/utils';

export type FeedbackState =
  | 'loading'
  | 'empty'
  | 'no-results'
  | 'error'
  | 'disabled'
  | 'readonly'
  | 'pending'
  | 'conflict';

interface StateFeedbackProps {
  state: FeedbackState;
  title: string;
  description?: string;
  actionLabel?: string;
  onAction?: () => void;
  icon?: ReactNode;
  className?: string;
}

const stateConfig: Record<
  FeedbackState,
  {
    container: string;
    iconBox: string;
    renderIcon: () => ReactNode;
    role?: 'status' | 'alert';
  }
> = {
  loading: {
    container: 'border-border bg-card',
    iconBox: 'bg-primary/10 text-primary',
    renderIcon: () => <Loader2 className="h-6 w-6 animate-spin" />,
    role: 'status',
  },
  empty: {
    container: 'border-border bg-card',
    iconBox: 'bg-surface-container-low text-on-surface-variant',
    renderIcon: () => <Inbox className="h-6 w-6" />,
  },
  'no-results': {
    container: 'border-border bg-card',
    iconBox: 'bg-surface-container-low text-on-surface-variant',
    renderIcon: () => <SearchX className="h-6 w-6" />,
  },
  error: {
    container: 'border-destructive/40 bg-destructive/10',
    iconBox: 'bg-destructive/15 text-destructive',
    renderIcon: () => <AlertCircle className="h-6 w-6" />,
    role: 'alert',
  },
  disabled: {
    container: 'border-border bg-surface-container-low opacity-75',
    iconBox: 'bg-surface-container text-muted-foreground',
    renderIcon: () => <Ban className="h-6 w-6" />,
  },
  readonly: {
    container: 'border-amber-600/30 bg-amber-500/10',
    iconBox: 'bg-amber-500/15 text-amber-700 dark:text-amber-300',
    renderIcon: () => <Lock className="h-6 w-6" />,
    role: 'status',
  },
  pending: {
    container: 'border-primary/25 bg-primary/5',
    iconBox: 'bg-primary/12 text-primary',
    renderIcon: () => <Clock className="h-6 w-6" />,
    role: 'status',
  },
  conflict: {
    container: 'border-amber-600/40 bg-amber-500/10',
    iconBox: 'bg-amber-500/20 text-amber-700 dark:text-amber-300',
    renderIcon: () => <AlertTriangle className="h-6 w-6" />,
    role: 'alert',
  },
};

/** Unified UI feedback card for loading, empty, error, readonly, pending, and conflict states. */
export function StateFeedback({
  state,
  title,
  description,
  actionLabel,
  onAction,
  icon,
  className,
}: StateFeedbackProps) {
  const cfg = stateConfig[state];
  return (
    <div
      data-feedback-state={state}
      role={cfg.role}
      className={cn(
        'rounded-xl border p-6 text-center flex flex-col items-center justify-center gap-3',
        cfg.container,
        className,
      )}
    >
      <div
        className={cn('w-12 h-12 rounded-xl flex items-center justify-center shrink-0', cfg.iconBox)}
        aria-hidden="true"
      >
        {icon ?? cfg.renderIcon()}
      </div>
      <div className="space-y-1 max-w-md">
        <h3 className="font-headline text-base font-semibold text-foreground">{title}</h3>
        {description && <p className="text-sm text-muted-foreground leading-relaxed">{description}</p>}
      </div>
      {actionLabel && onAction && (
        <Button
          type="button"
          variant={state === 'error' ? 'destructive' : 'outline'}
          size="sm"
          onClick={onAction}
        >
          {actionLabel}
        </Button>
      )}
    </div>
  );
}
