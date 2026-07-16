import { ChevronDown, ChevronRight } from 'lucide-react';
import { type ReactNode } from 'react';
import { BenchCard } from './card.js';
import { Text } from './text.js';
import { cn } from '../../lib/cn.js';

export const Chevron = ({ open, className }: { open: boolean; className?: string }) =>
  open ? (
    <ChevronDown className={cn('shrink-0 text-bench-ink', className)} />
  ) : (
    <ChevronRight className={cn('shrink-0 text-bench-ink', className)} />
  );

type CollapsibleCardProps = {
  id?: string;
  title: ReactNode;
  open: boolean;
  onToggleOpen: () => void;
  children: ReactNode;
  className?: string;
};

// The square-cornered bench card with a chevron + uppercase heading that
// expands to reveal its body. Shared by refine-lab's config sections and the
// about page's benchmark categories so the two stay visually identical.
export const CollapsibleCard = ({ id, title, open, onToggleOpen, children, className }: CollapsibleCardProps) => (
  <BenchCard id={id} className={cn('rounded-[4px] p-0', className)}>
    <button
      type="button"
      onClick={onToggleOpen}
      className={cn('flex w-full items-center gap-2 px-6 pt-6', open ? 'pb-2' : 'pb-6')}
      aria-expanded={open}
    >
      <Chevron open={open} className="size-5" />
      <Text variant="sectionHeading">{title}</Text>
    </button>
    {open && <div className="flex flex-col px-6 pb-6">{children}</div>}
  </BenchCard>
);
