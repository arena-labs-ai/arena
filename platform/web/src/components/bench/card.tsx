import { type ComponentPropsWithoutRef } from 'react';
import { cn } from '../../lib/cn.js';

type DivProps = ComponentPropsWithoutRef<'div'>;

export const BenchCard = ({ className, children, ...rest }: DivProps) => (
  <div className={cn('rounded-2xl border border-bench-card-border bg-bench-card p-6', className)} {...rest}>
    {children}
  </div>
);
