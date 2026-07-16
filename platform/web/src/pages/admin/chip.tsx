import { Text } from '../../components/bench/text.js';
import { cn } from '../../lib/cn.js';

// Toggle chip for the admin filter/sort rows.
export const Chip = ({ label, active, onClick }: { label: string; active: boolean; onClick: () => void }) => (
  <button
    type="button"
    onClick={onClick}
    aria-pressed={active}
    className={cn(
      'inline-flex cursor-pointer items-center justify-center rounded-full border px-3 py-1.5 transition-colors',
      active
        ? 'border-bench-accent bg-bench-accent/10 text-bench-accent'
        : 'border-bench-border text-bench-ink/60 hover:border-bench-accent hover:text-bench-ink',
    )}
  >
    <Text variant="cardBadge" className="text-current leading-none">
      {label}
    </Text>
  </button>
);
