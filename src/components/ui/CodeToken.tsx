import type { ReactNode } from 'react';
import { cn } from '@/lib/utils';

interface CodeTokenProps {
  children: ReactNode;
  className?: string;
}

/** BiDi-isolated monospace token for invoice IDs, SKUs, barcodes, and ISO dates. */
export function CodeToken({ children, className }: CodeTokenProps) {
  return (
    <bdi
      dir="ltr"
      className={cn('font-mono tabular-nums bidi-isolate inline-block', className)}
    >
      {children}
    </bdi>
  );
}
