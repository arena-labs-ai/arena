import { type ComponentPropsWithoutRef } from 'react';
import { cn } from '../../lib/cn.js';

type InputProps = ComponentPropsWithoutRef<'input'>;

export const Input = ({ className, ...rest }: InputProps) => (
  <input
    className={cn(
      'h-12 w-full rounded border border-bench-border bg-bench-card px-4 text-sm text-bench-ink',
      'placeholder:text-bench-rule',
      'focus-visible:border-bench-accent focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-bench-accent',
      'disabled:cursor-not-allowed disabled:opacity-50',
      className,
    )}
    {...rest}
  />
);
