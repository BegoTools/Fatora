import { useEffect, useId, useRef, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { X } from 'lucide-react';
import { FocusTrap } from '@/components/ui/FocusTrap';
import { isTopModal, pushModal, removeModal } from '@/components/ui/modalStack';
import { cn } from '@/lib/utils';

const sizeClasses = {
  sm: 'max-w-sm',
  md: 'max-w-md',
  lg: 'max-w-lg',
  xl: 'max-w-xl',
  '2xl': 'max-w-2xl',
  '3xl': 'max-w-3xl',
} as const;

export interface ModalShellProps {
  open?: boolean;
  onClose: () => void;
  preventClose?: boolean;
  title?: ReactNode;
  subtitle?: ReactNode;
  icon?: ReactNode;
  headerActions?: ReactNode;
  footer?: ReactNode;
  size?: keyof typeof sizeClasses;
  role?: 'dialog' | 'alertdialog';
  testId?: string;
  bodyClassName?: string;
  panelClassName?: string;
  closeLabel?: string;
  showCloseButton?: boolean;
  closeOnBackdropClick?: boolean;
  children: ReactNode;
}

/**
 * Standardized accessible modal shell with top-layer Escape stacking,
 * FocusTrap keyboard containment, and automatic focus restoration on close.
 */
export function ModalShell({
  open = true,
  onClose,
  preventClose = false,
  title,
  subtitle,
  icon,
  headerActions,
  footer,
  size = 'md',
  role = 'dialog',
  testId,
  bodyClassName,
  panelClassName,
  closeLabel,
  showCloseButton = true,
  closeOnBackdropClick = false,
  children,
}: ModalShellProps) {
  const { i18n } = useTranslation();
  const isRTL = i18n.language === 'ar';
  const modalId = useId();
  const titleId = useId();
  const onCloseRef = useRef(onClose);
  const preventCloseRef = useRef(preventClose);
  const previousFocusRef = useRef<HTMLElement | null>(null);

  useEffect(() => {
    onCloseRef.current = onClose;
  }, [onClose]);

  useEffect(() => {
    preventCloseRef.current = preventClose;
  }, [preventClose]);

  useEffect(() => {
    if (!open) return;

    previousFocusRef.current =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    pushModal(modalId);

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      if (!isTopModal(modalId) || preventCloseRef.current) return;
      e.preventDefault();
      e.stopPropagation();
      onCloseRef.current();
    };

    window.addEventListener('keydown', handleKeyDown, true);
    return () => {
      window.removeEventListener('keydown', handleKeyDown, true);
      removeModal(modalId);
      const prev = previousFocusRef.current;
      if (prev && prev.isConnected) {
        requestAnimationFrame(() => {
          if (prev.isConnected) prev.focus();
        });
      }
    };
  }, [modalId, open]);

  if (!open) return null;

  const resolvedCloseLabel = closeLabel || (isRTL ? 'إغلاق' : 'Close');

  return (
    <div
      role={role}
      aria-modal="true"
      aria-labelledby={title ? titleId : undefined}
      data-testid={testId}
      onClick={
        closeOnBackdropClick && !preventClose
          ? () => onCloseRef.current()
          : undefined
      }
      className="fixed inset-0 z-50 flex items-center justify-center p-4 pb-16 sm:pb-6 bg-black/50 backdrop-blur-[1px] overflow-y-auto animate-fade-in"
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className={cn(
          'bg-card text-foreground border border-border rounded-2xl shadow-xl w-full max-h-[86vh] flex flex-col overflow-hidden my-auto',
          sizeClasses[size],
          panelClassName,
        )}
      >
        <FocusTrap active={open}>
          <div className="flex flex-col max-h-[86vh] min-h-0">
            {title && (
              <div className="px-5 py-4 border-b border-border flex items-center justify-between gap-3 shrink-0">
                <div className="flex items-center gap-3 min-w-0">
                  {icon && (
                    <div className="w-9 h-9 rounded-[10px] bg-surface-container-low text-primary border border-border flex items-center justify-center shrink-0">
                      {icon}
                    </div>
                  )}
                  <div className="min-w-0">
                    <h3
                      id={titleId}
                      className="font-headline text-base md:text-lg font-bold text-foreground truncate"
                    >
                      {title}
                    </h3>
                    {subtitle && (
                      <p className="text-xs text-muted-foreground mt-0.5 truncate">{subtitle}</p>
                    )}
                  </div>
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  {headerActions}
                  {showCloseButton && (
                    <button
                      type="button"
                      disabled={preventClose}
                      onClick={() => onCloseRef.current()}
                      aria-label={resolvedCloseLabel}
                      className="p-1.5 rounded-[8px] text-muted-foreground hover:bg-surface-container-low hover:text-foreground disabled:opacity-40 transition-colors"
                    >
                      <X size={18} />
                    </button>
                  )}
                </div>
              </div>
            )}

            <div className={cn('p-5 overflow-y-auto flex-1 min-h-0', bodyClassName)}>
              {children}
            </div>

            {footer && (
              <div className="px-5 py-3.5 border-t border-border bg-surface-container-low flex items-center justify-end gap-2 shrink-0">
                {footer}
              </div>
            )}
          </div>
        </FocusTrap>
      </div>
    </div>
  );
}
