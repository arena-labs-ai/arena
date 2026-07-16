import * as SelectPrimitive from '@radix-ui/react-select';
import { Check, ChevronDown } from 'lucide-react';
import { type ComponentPropsWithoutRef } from 'react';
import { cn } from '../../lib/cn.js';

export const Select = SelectPrimitive.Root;
export const SelectValue = SelectPrimitive.Value;

type TriggerProps = ComponentPropsWithoutRef<typeof SelectPrimitive.Trigger>;

export const SelectTrigger = ({ className, children, ...rest }: TriggerProps) => (
  <SelectPrimitive.Trigger
    className={cn(
      'flex h-12 w-full items-center justify-between gap-2 rounded border border-bench-border bg-bench-card px-4 text-sm text-bench-ink',
      'data-[placeholder]:text-bench-rule',
      'focus:border-bench-accent focus:outline-none focus:ring-1 focus:ring-bench-accent',
      'disabled:cursor-not-allowed disabled:opacity-50',
      className,
    )}
    {...rest}
  >
    {children}
    <SelectPrimitive.Icon asChild>
      <ChevronDown className="size-4 shrink-0 text-bench-ink-muted" />
    </SelectPrimitive.Icon>
  </SelectPrimitive.Trigger>
);

type ContentProps = ComponentPropsWithoutRef<typeof SelectPrimitive.Content>;

export const SelectContent = ({ className, children, position = 'popper', ...rest }: ContentProps) => (
  <SelectPrimitive.Portal>
    <SelectPrimitive.Content
      position={position}
      className={cn(
        'z-50 max-h-72 min-w-[var(--radix-select-trigger-width)] overflow-hidden rounded-lg border border-bench-border bg-bench-card shadow-md',
        position === 'popper' && 'data-[side=bottom]:translate-y-1 data-[side=top]:-translate-y-1',
        className,
      )}
      {...rest}
    >
      <SelectPrimitive.Viewport className="p-1">{children}</SelectPrimitive.Viewport>
    </SelectPrimitive.Content>
  </SelectPrimitive.Portal>
);

type ItemProps = ComponentPropsWithoutRef<typeof SelectPrimitive.Item>;

export const SelectItem = ({ className, children, ...rest }: ItemProps) => (
  <SelectPrimitive.Item
    className={cn(
      'relative flex w-full cursor-pointer select-none items-center rounded px-3 py-2 pr-8 text-sm text-bench-ink outline-none',
      'data-[highlighted]:bg-bench-muted-bg data-[state=checked]:font-medium',
      className,
    )}
    {...rest}
  >
    <SelectPrimitive.ItemText>{children}</SelectPrimitive.ItemText>
    <span className="absolute right-2 flex items-center">
      <SelectPrimitive.ItemIndicator>
        <Check className="size-4 text-bench-accent" />
      </SelectPrimitive.ItemIndicator>
    </span>
  </SelectPrimitive.Item>
);
