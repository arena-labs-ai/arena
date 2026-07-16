import type { LabStatus } from '@arena/api/contract';
import { Text } from './text.js';
import { cn } from '../../lib/cn.js';

type Variant = { label: string; pill: string; text: string; dot: string };

// Lab status pill (per Figma): a coloured dot + label. A lab with an active
// instance shows Live (green dot); otherwise it shows its stored status — Ready
// and the build/terminal states — all with a grey dot. "Live" is derived from
// instances (see isLabLive), never a stored status.
const LIVE: Variant = { label: 'Live', pill: 'bg-bench-live-bg', text: 'text-bench-live', dot: 'bg-bench-live' };

const STATUS: Record<LabStatus, Variant> = {
  ready: { label: 'Ready', pill: 'bg-bench-ink/10', text: 'text-bench-ink-soft', dot: 'bg-bench-ink-muted' },
  building: { label: 'Building', pill: 'bg-bench-accent/15', text: 'text-bench-accent', dot: 'bg-bench-ink-muted' },
  verifying: { label: 'Verifying', pill: 'bg-bench-accent/15', text: 'text-bench-accent', dot: 'bg-bench-ink-muted' },
  draft: { label: 'Draft', pill: 'bg-bench-ink/10', text: 'text-bench-ink-soft', dot: 'bg-bench-ink-muted' },
  failed: { label: 'Failed', pill: 'bg-bench-warn-bg', text: 'text-bench-warn', dot: 'bg-bench-ink-muted' },
  deleted: { label: 'Deleted', pill: 'bg-bench-ink/10', text: 'text-bench-ink-soft', dot: 'bg-bench-ink-muted' },
};

export const LabStatusBadge = ({ status, live = false }: { status: LabStatus; live?: boolean }) => {
  const variant = live ? LIVE : STATUS[status];
  return (
    <span className={cn('inline-flex items-center gap-1.5 rounded-full px-2.5 py-1', variant.pill)}>
      <span className={cn('size-2 rounded-full', variant.dot)} />
      <Text variant="cardBadge" className={cn('text-[11px]', variant.text)}>
        {variant.label}
      </Text>
    </span>
  );
};

type LevelBadgeProps = {
  level: string;
};

export const LevelBadge = ({ level }: LevelBadgeProps) => (
  <span className="inline-flex items-center rounded-full bg-bench-warn-bg px-3 py-1">
    <Text variant="badge" className="text-bench-warn">
      {level}
    </Text>
  </span>
);
