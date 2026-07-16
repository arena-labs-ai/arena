import * as Select from '@radix-ui/react-select';
import { Check, ChevronDown } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { Text } from './text.js';
import { cn } from '../../lib/cn.js';

const triggerClass =
  'inline-flex cursor-pointer items-center gap-1 rounded-[32px] border-2 border-bench-accent py-1 pl-4 pr-3 outline-none transition-colors hover:bg-bench-accent/5 focus-visible:ring-2 focus-visible:ring-bench-accent';

const filterTriggerClass =
  'inline-flex cursor-pointer items-center gap-1 rounded-2xl border border-bench-accent py-2 pl-3 pr-2 outline-none transition-colors hover:bg-bench-accent/5 focus-visible:ring-2 focus-visible:ring-bench-accent';

const menuClass =
  'z-50 max-h-72 min-w-[var(--radix-select-trigger-width)] overflow-y-auto rounded-xl border border-bench-accent/40 bg-bench-card shadow-lg';

const itemClass =
  'flex cursor-pointer items-center justify-between gap-4 rounded-lg px-3 py-2 text-[16px] text-bench-ink outline-none transition-colors data-[highlighted]:bg-bench-accent/10 data-[state=checked]:text-bench-accent';

const defaultFormat = (value: string): string => value.replace(/_/g, ' ');

const useDropdown = () => {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: MouseEvent) => {
      if (ref.current && event.target instanceof Node && !ref.current.contains(event.target)) setOpen(false);
    };
    const onKeyDown = (event: KeyboardEvent) => event.key === 'Escape' && setOpen(false);
    document.addEventListener('mousedown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('mousedown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [open]);

  return { open, setOpen, ref };
};

type Option<T extends string> = { value: T; label: string };

type ChipSelectProps<T extends string> = {
  value: T;
  onChange: (value: T) => void;
  options: readonly T[];
  format?: (value: T) => string;
  ariaLabel?: string;
  // Options shown but not selectable (e.g. premium-gated). Tagged with `disabledHint`.
  disabledOptions?: readonly T[];
  disabledHint?: string;
};

const ChipSelect = <T extends string>({
  value,
  onChange,
  options,
  format = defaultFormat,
  ariaLabel,
  disabledOptions,
  disabledHint = 'Premium',
  triggerClassName,
  textVariant,
  chevronClass,
}: ChipSelectProps<T> & {
  triggerClassName: string;
  textVariant: 'promptChip' | 'filterChip';
  chevronClass: string;
}) => (
  <Select.Root
    value={value}
    onValueChange={raw => {
      const next = options.find(option => option === raw);
      if (next !== undefined) onChange(next);
    }}
  >
    <Select.Trigger className={triggerClassName} aria-label={ariaLabel ?? format(value)}>
      <Select.Value asChild>
        <Text variant={textVariant}>{format(value)}</Text>
      </Select.Value>
      <Select.Icon>
        <ChevronDown className={cn(chevronClass, 'text-bench-accent')} />
      </Select.Icon>
    </Select.Trigger>
    <Select.Portal>
      <Select.Content position="popper" sideOffset={6} className={menuClass}>
        <Select.Viewport className="p-1">
          {options.map(option => {
            const disabled = disabledOptions?.includes(option) ?? false;
            return (
              <Select.Item
                key={option}
                value={option}
                disabled={disabled}
                className={cn(
                  itemClass,
                  disabled && 'cursor-not-allowed text-bench-ink/35 data-[highlighted]:bg-transparent',
                )}
              >
                <Select.ItemText>{format(option)}</Select.ItemText>
                {disabled ? (
                  <span className="rounded-full bg-bench-accent/10 px-2 py-0.5 text-[11px] font-medium uppercase tracking-wide text-bench-accent/70">
                    {disabledHint}
                  </span>
                ) : (
                  <Select.ItemIndicator>
                    <Check className="size-4 text-bench-accent" />
                  </Select.ItemIndicator>
                )}
              </Select.Item>
            );
          })}
        </Select.Viewport>
      </Select.Content>
    </Select.Portal>
  </Select.Root>
);

export const PromptChip = <T extends string>(props: ChipSelectProps<T>) => (
  <ChipSelect {...props} triggerClassName={triggerClass} textVariant="promptChip" chevronClass="size-6" />
);

// Compact sibling for dense rows where the 32px prompt chip would dwarf the text.
export const SelectChip = <T extends string>(props: ChipSelectProps<T>) => (
  <ChipSelect {...props} triggerClassName={filterTriggerClass} textVariant="filterChip" chevronClass="size-4" />
);

type PromptMultiChipProps<T extends string> = {
  values: T[];
  onChange: (values: T[]) => void;
  options: readonly Option<T>[];
};

export const PromptMultiChip = <T extends string>({ values, onChange, options }: PromptMultiChipProps<T>) => {
  const { open, setOpen, ref } = useDropdown();

  const toggle = (value: T) => onChange(values.includes(value) ? values.filter(v => v !== value) : [...values, value]);

  const first = options.find(option => values.includes(option.value))?.label;
  const extra = values.length - (first ? 1 : 0);
  const summary = first ? (extra > 0 ? `${first} + ${extra}` : first) : 'select…';

  return (
    <div ref={ref} className="relative inline-block">
      <button
        type="button"
        className={triggerClass}
        aria-haspopup="listbox"
        aria-expanded={open}
        onClick={() => setOpen(o => !o)}
      >
        <Text variant="promptChip">{summary}</Text>
        <ChevronDown className="size-6 text-bench-accent" />
      </button>
      {open && (
        <div className={cn(menuClass, 'absolute left-0 top-[calc(100%+6px)] p-1')} role="listbox">
          {options.map(option => {
            const checked = values.includes(option.value);
            return (
              <button
                key={option.value}
                type="button"
                role="option"
                aria-selected={checked}
                onClick={() => toggle(option.value)}
                className={cn(itemClass, 'w-full hover:bg-bench-accent/10', checked && 'text-bench-accent')}
              >
                <span>{option.label}</span>
                {checked && <Check className="size-4 text-bench-accent" />}
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
};

type FilterMultiChipProps<T extends string> = {
  label: string;
  options: readonly Option<T>[];
  selected: T[];
  onChange: (values: T[]) => void;
};

export const FilterMultiChip = <T extends string>({ label, options, selected, onChange }: FilterMultiChipProps<T>) => {
  const { open, setOpen, ref } = useDropdown();

  const toggle = (value: T) =>
    onChange(selected.includes(value) ? selected.filter(v => v !== value) : [...selected, value]);

  const allSelected = selected.length === options.length;
  const summary = allSelected ? label : selected.length === 0 ? `${label} · none` : `${label} · ${selected.length}`;

  return (
    <div ref={ref} className="relative inline-block">
      <button
        type="button"
        className={filterTriggerClass}
        aria-haspopup="listbox"
        aria-expanded={open}
        onClick={() => setOpen(o => !o)}
      >
        <Text variant="filterChip">{summary}</Text>
        <ChevronDown className="size-4 text-bench-accent" />
      </button>
      {open && (
        <div className={cn(menuClass, 'absolute right-0 top-[calc(100%+6px)] p-1')} role="listbox">
          {options.map(option => {
            const checked = selected.includes(option.value);
            return (
              <button
                key={option.value}
                type="button"
                role="option"
                aria-selected={checked}
                onClick={() => toggle(option.value)}
                className={cn(
                  itemClass,
                  'w-full whitespace-nowrap hover:bg-bench-accent/10',
                  checked && 'text-bench-accent',
                )}
              >
                <span>{option.label}</span>
                {checked && <Check className="size-4 text-bench-accent" />}
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
};
