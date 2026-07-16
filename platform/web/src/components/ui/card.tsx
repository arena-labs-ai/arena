import { type ComponentPropsWithoutRef, type ReactNode } from 'react';
import { Typography } from './typography.js';
import { cn } from '../../lib/cn.js';

type DivProps = ComponentPropsWithoutRef<'div'>;

export const Card = ({ className, children, ...rest }: DivProps) => (
  <div
    data-slot="card"
    className={cn('flex flex-col gap-3 rounded-2xl bg-bench-card p-5 shadow-sm ring-1 ring-bench-border', className)}
    {...rest}
  >
    {children}
  </div>
);

export const CardTitle = ({ className, children, ...rest }: DivProps) => (
  <div data-slot="card-title" className={cn('flex items-center', className)} {...rest}>
    <Typography variant="textNormalEmphasis">{children}</Typography>
  </div>
);

export const CardContent = ({ className, children, ...rest }: DivProps) => (
  <div data-slot="card-content" className={cn('flex flex-col gap-2', className)} {...rest}>
    {children}
  </div>
);

export const CardStack = ({ className, children, ...rest }: DivProps) => (
  <div data-slot="card-stack" className={cn('flex flex-1 flex-col divide-y divide-bench-border', className)} {...rest}>
    {children}
  </div>
);

type CardItemProps = DivProps & { children?: ReactNode };

export const CardItem = ({ className, children, ...rest }: CardItemProps) => (
  <div
    data-slot="card-item"
    className={cn('flex items-center justify-between py-3 first:pt-0 last:pb-0', className)}
    {...rest}
  >
    {children}
  </div>
);
