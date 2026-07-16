import * as LabelPrimitive from '@radix-ui/react-label';
import { type ComponentPropsWithoutRef } from 'react';
import { cn } from '../../lib/cn.js';

type LabelProps = ComponentPropsWithoutRef<typeof LabelPrimitive.Root>;

export const Label = ({ className, ...rest }: LabelProps) => (
  <LabelPrimitive.Root className={cn('text-xs leading-5 text-bench-rule', className)} {...rest} />
);
