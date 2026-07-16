import { Search } from 'lucide-react';
import { Input } from './input.js';
import { cn } from '../../lib/cn.js';

type SearchInputProps = {
  value: string;
  onChange: (value: string) => void;
  placeholder: string;
  ariaLabel: string;
  // Wrapper width/layout (e.g. 'w-[220px]', 'min-w-[260px] flex-1').
  className?: string;
  // Extra input classes on top of the search padding.
  inputClassName?: string;
};

// Text input with a leading search icon, shared by the dashboard and admin lists.
export const SearchInput = ({
  value,
  onChange,
  placeholder,
  ariaLabel,
  className,
  inputClassName,
}: SearchInputProps) => (
  <div className={cn('relative', className)}>
    <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-bench-ink/40" />
    <Input
      value={value}
      onChange={event => onChange(event.target.value)}
      placeholder={placeholder}
      className={cn('pl-9', inputClassName)}
      aria-label={ariaLabel}
    />
  </div>
);
