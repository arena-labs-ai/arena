import * as Checkbox from '@radix-ui/react-checkbox';
import { Check, Minus } from 'lucide-react';
import { cn } from '../../lib/cn.js';

type BenchCheckboxProps = {
  checked: boolean | 'indeterminate';
  onCheckedChange: (checked: boolean) => void;
  disabled?: boolean;
  className?: string;
  'aria-label': string;
};

export const BenchCheckbox = ({ checked, onCheckedChange, disabled, className, ...rest }: BenchCheckboxProps) => (
  <Checkbox.Root
    checked={checked}
    onCheckedChange={value => onCheckedChange(value === true)}
    disabled={disabled}
    className={cn(
      'flex size-4 shrink-0 items-center justify-center rounded-[4px] border border-bench-ink/40 bg-bench-card transition-colors',
      'hover:border-bench-accent',
      'data-[state=checked]:border-bench-accent data-[state=checked]:bg-bench-accent',
      'data-[state=indeterminate]:border-bench-accent data-[state=indeterminate]:bg-bench-accent',
      'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-bench-accent focus-visible:ring-offset-1',
      'disabled:cursor-not-allowed disabled:opacity-40 disabled:hover:border-bench-ink/40',
      className,
    )}
    {...rest}
  >
    <Checkbox.Indicator>
      {checked === 'indeterminate' ? (
        <Minus className="size-3 text-bench-on-accent" strokeWidth={3} />
      ) : (
        <Check className="size-3 text-bench-on-accent" strokeWidth={3} />
      )}
    </Checkbox.Indicator>
  </Checkbox.Root>
);
