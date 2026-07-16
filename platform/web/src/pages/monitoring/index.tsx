import type { CostWindow, HealthStatus, Monitoring } from '@arena/api/contract';
import { useQuery } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import { Card, CardItem, CardStack } from '../../components/ui/card.js';
import { Typography } from '../../components/ui/typography.js';
import { api } from '../../lib/api.js';
import { cn } from '../../lib/cn.js';
import { formatDate, formatUsd } from '../../lib/format.js';

const HEALTH_TONE: Record<HealthStatus, string> = {
  ok: 'bg-bench-ok-bg text-bench-ok-fg',
  degraded: 'bg-bench-pending-bg text-bench-pending-fg',
  down: 'bg-bench-danger-bg text-bench-danger-fg',
  skipped: 'bg-bench-muted-bg text-bench-ink-muted',
};

const HealthBadge = ({ status }: { status: HealthStatus }) => (
  <span className={cn('inline-flex rounded-full px-2.5 py-0.5', HEALTH_TONE[status])}>
    <Typography variant="textButton" className="uppercase tracking-wide">
      {status}
    </Typography>
  </span>
);

const StatCard = ({ label, value }: { label: string; value: string }) => (
  <Card>
    <Typography variant="textLabel">{label}</Typography>
    <Typography variant="textBigInfo">{value}</Typography>
  </Card>
);

// Section heading that sits *outside* its card, grouping the boxes beneath it.
const SectionHeading = ({ children, aside }: { children: ReactNode; aside?: ReactNode }) => (
  <div className="flex items-center justify-between">
    <Typography variant="textBigInfo" className="text-xl">
      {children}
    </Typography>
    {aside}
  </div>
);

// Column heading *inside* a card; styled distinctly from the rows beneath it.
const ColumnHeading = ({ children }: { children: ReactNode }) => (
  <Typography
    variant="textNormalEmphasis"
    className="border-b border-bench-border pb-1.5 text-sm font-bold uppercase tracking-wider"
  >
    {children}
  </Typography>
);

const HealthSection = ({ health }: { health: Monitoring['health'] }) => (
  <Card>
    <CardStack>
      {health.components.map(c => (
        <CardItem key={c.name}>
          <div className="flex min-w-0 flex-col gap-0.5">
            <Typography variant="textNormal">{c.name}</Typography>
            {c.detail ? (
              <Typography variant="textCaption" className="truncate">
                {c.detail}
              </Typography>
            ) : null}
          </div>
          <div className="flex shrink-0 items-center gap-3">
            {c.latencyMs !== null ? <Typography variant="textCaption">{c.latencyMs} ms</Typography> : null}
            <HealthBadge status={c.status} />
          </div>
        </CardItem>
      ))}
    </CardStack>
  </Card>
);

const WindowPanel = ({ title, window: w }: { title: string; window: CostWindow }) => (
  <Card className="min-h-0">
    <div className="flex items-baseline justify-between border-b border-bench-border pb-3">
      <Typography variant="textBigInfo" className="text-xl">
        {title}
      </Typography>
      <Typography variant="textBigInfo" className="text-xl">
        {formatUsd(w.totalUsd)}
      </Typography>
    </div>

    <div className="grid grid-cols-1 gap-x-6 gap-y-2 sm:grid-cols-2">
      <div className="flex min-w-0 flex-col gap-2">
        <ColumnHeading>Top labs</ColumnHeading>
        <CardStack>
          {w.topLabs.length === 0 ? (
            <Typography variant="textCaption">No labs in window.</Typography>
          ) : (
            w.topLabs.map(l => (
              <CardItem key={l.labId}>
                <div className="flex min-w-0 flex-col gap-0.5">
                  <Typography variant="textNormal" className="truncate">
                    {l.name}
                  </Typography>
                  <Typography variant="textCaption" className="truncate">
                    {l.ownerEmail}
                  </Typography>
                </div>
                <Typography variant="textNormalEmphasis">{formatUsd(l.costUsd)}</Typography>
              </CardItem>
            ))
          )}
        </CardStack>
      </div>

      <div className="flex min-w-0 flex-col gap-2">
        <ColumnHeading>Top owners</ColumnHeading>
        <CardStack>
          {w.topOwners.length === 0 ? (
            <Typography variant="textCaption">No owners in window.</Typography>
          ) : (
            w.topOwners.map(o => (
              <CardItem key={o.ownerEmail}>
                <div className="flex min-w-0 flex-col gap-0.5">
                  <Typography variant="textNormal" className="truncate">
                    {o.ownerEmail}
                  </Typography>
                  <Typography variant="textCaption">
                    {o.labCount} labs · since {formatDate(o.firstLabAt)}
                  </Typography>
                </div>
                <Typography variant="textNormalEmphasis">{formatUsd(o.totalUsd)}</Typography>
              </CardItem>
            ))
          )}
        </CardStack>
      </div>
    </div>
  </Card>
);

const MonitoringBody = ({ data }: { data: Monitoring }) => (
  <>
    <section className="flex flex-col gap-3">
      <SectionHeading aside={<HealthBadge status={data.health.status} />}>System health</SectionHeading>
      <HealthSection health={data.health} />
    </section>

    <section className="flex flex-col gap-3">
      <SectionHeading>Lab cost</SectionHeading>
      <div className="grid grid-cols-2 gap-4 md:grid-cols-4">
        <StatCard label="Total spend" value={formatUsd(data.cost.allTime.totalUsd)} />
        <StatCard label="Labs tracked" value={String(data.cost.allTime.labsTracked)} />
        <StatCard label="Labs untracked" value={String(data.cost.allTime.labsUntracked)} />
        <StatCard label="Avg / lab" value={formatUsd(data.cost.allTime.avgPerLabUsd)} />
      </div>
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
        <WindowPanel title="Current month" window={data.cost.windows.currentMonth} />
        <WindowPanel title="Trailing 30 days" window={data.cost.windows.trailing30d} />
      </div>
    </section>
  </>
);

export const MonitoringPage = () => {
  // AdminLayout only mounts this once the server confirms isAdmin, so we can
  // fetch unconditionally and skip the in-page admin guard.
  const monQuery = useQuery({
    queryKey: ['monitoring'],
    queryFn: () => api.monitoring(),
    refetchInterval: 30_000,
  });

  return (
    <div className="mx-auto flex max-w-6xl flex-col gap-6">
      <Typography variant="textBigInfo">Monitoring</Typography>
      {monQuery.isPending ? (
        <Typography variant="textCaption">Loading…</Typography>
      ) : monQuery.isError ? (
        <Typography variant="textCaption" className="text-bench-warn">
          Failed to load monitoring: {monQuery.error.message}
        </Typography>
      ) : (
        <MonitoringBody data={monQuery.data} />
      )}
    </div>
  );
};
