import type { Role } from '@arena/api/contract';
import { Text } from '../../components/bench/text.js';
import { cn } from '../../lib/cn.js';

// Plan/role chip plus an optional admin marker, shared by the user list and the
// user-detail header.
export const RoleBadge = ({ role, isAdmin }: { role: Role; isAdmin: boolean }) => (
  <span className="flex items-center gap-1.5">
    <span
      className={cn(
        'rounded-full px-2 py-0.5',
        role === 'premium' ? 'bg-bench-pending-bg text-bench-pending-fg' : 'bg-bench-muted-bg text-bench-ink-muted',
      )}
    >
      <Text variant="cardBadge" className="text-current">
        {role}
      </Text>
    </span>
    {isAdmin && (
      <span className="rounded-full bg-bench-accent/10 px-2 py-0.5">
        <Text variant="cardBadge" className="text-bench-accent">
          admin
        </Text>
      </span>
    )}
  </span>
);
