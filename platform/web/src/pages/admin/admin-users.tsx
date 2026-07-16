import type { AdminInstanceRow, AdminUsersQuery, Role } from '@arena/api/contract';
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowRight, ChevronDown, ChevronRight, ExternalLink } from 'lucide-react';
import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { toast } from 'sonner';
import { Chip } from './chip.js';
import { Pager } from './pager.js';
import { RoleBadge } from './role-badge.js';
import { CtaButton } from '../../components/bench/cta-button.js';
import { Text } from '../../components/bench/text.js';
import { ConfirmDialog } from '../../components/ui/confirm-dialog.js';
import { SearchInput } from '../../components/ui/search-input.js';
import { api } from '../../lib/api.js';
import { cn } from '../../lib/cn.js';
import { formatElapsed, formatRelativePast } from '../../lib/format-relative.js';
import { useDebouncedValue } from '../../lib/use-debounced-value.js';
import { useNow } from '../../lib/use-now.js';

type PlanFilter = 'all' | Role;

export const AdminUsers = () => {
  const now = useNow(60_000);
  const navigate = useNavigate();
  const queryClient = useQueryClient();

  const [searchInput, setSearchInput] = useState('');
  const search = useDebouncedValue(searchInput, 250);
  const [plan, setPlan] = useState<PlanFilter>('all');
  const [hasRunning, setHasRunning] = useState(false);
  const [hasLabs, setHasLabs] = useState(false);
  const [page, setPage] = useState(1);
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const [pendingDestroy, setPendingDestroy] = useState<AdminInstanceRow | null>(null);

  // Reset to the first page whenever the (debounced) search or any filter changes.
  useEffect(() => setPage(1), [search, plan, hasRunning, hasLabs]);

  const usersQuery = useQuery({
    queryKey: ['admin', 'users', page, search, plan, hasRunning, hasLabs],
    queryFn: () => {
      // Build conditionally — exactOptionalPropertyTypes forbids passing an
      // explicit `undefined` for the optional filter fields.
      const query: AdminUsersQuery = { page, search };
      if (plan !== 'all') query.plan = plan;
      if (hasRunning) query.hasRunning = true;
      if (hasLabs) query.hasLabs = true;
      return api.adminUsersList(query);
    },
    placeholderData: keepPreviousData,
  });

  // Headline count of running instances across all users, shown by the filters.
  const overviewQuery = useQuery({
    queryKey: ['admin', 'instances'],
    queryFn: () => api.adminInstancesOverview(),
  });

  const destroy = useMutation({
    mutationFn: (instance: AdminInstanceRow) => api.labsInstancesDestroy(instance.labId, instance.id),
    onSuccess: (_result, instance) => {
      // Refetch the user list (instances are embedded there now) and the badge.
      void queryClient.invalidateQueries({ queryKey: ['admin', 'users'] });
      void queryClient.invalidateQueries({ queryKey: ['admin', 'instances'] });
      toast.success(`Destroying instance on “${instance.labName}”`);
    },
    onError: (error: Error) => toast.error(`Couldn't destroy instance: ${error.message}`),
    // Close the confirm dialog only once the request settles, so it stays open
    // (showing the disabled/pending confirm button) while the destroy is in flight.
    onSettled: () => setPendingDestroy(null),
  });

  const toggle = (sub: string) =>
    setExpanded(previous => {
      const next = new Set(previous);
      if (next.has(sub)) next.delete(sub);
      else next.add(sub);
      return next;
    });

  const data = usersQuery.data;

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center gap-3">
        <SearchInput
          value={searchInput}
          onChange={setSearchInput}
          placeholder="Search users by email…"
          ariaLabel="Search users by email"
          className="min-w-[260px] flex-1"
        />
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <Text variant="cardBadge" className="text-bench-ink/40">
          Plan
        </Text>
        <Chip label="All" active={plan === 'all'} onClick={() => setPlan('all')} />
        <Chip label="Premium" active={plan === 'premium'} onClick={() => setPlan('premium')} />
        <Chip label="Free" active={plan === 'free'} onClick={() => setPlan('free')} />
        <span className="mx-1 h-5 w-px bg-bench-border" />
        <Chip label="Has running" active={hasRunning} onClick={() => setHasRunning(value => !value)} />
        <Chip label="Has labs" active={hasLabs} onClick={() => setHasLabs(value => !value)} />
        <div className="ml-auto flex items-center gap-2 rounded-full bg-bench-live-bg px-3 py-1.5">
          <span className="size-2 rounded-full bg-bench-live" />
          <Text variant="cardBadge" className="text-bench-ink/70">
            {overviewQuery.data?.totalRunning ?? 0} running{' '}
            {overviewQuery.data?.totalRunning === 1 ? 'instance' : 'instances'}
          </Text>
        </div>
      </div>

      {usersQuery.isPending ? (
        <Text variant="body" className="text-bench-ink/60">
          Loading users…
        </Text>
      ) : usersQuery.isError ? (
        <Text variant="body" className="text-bench-warn">
          Failed to load users: {usersQuery.error.message}
        </Text>
      ) : data && data.items.length === 0 ? (
        <Text variant="body" className="text-bench-ink/60">
          No users match the current filters.
        </Text>
      ) : (
        <div className="flex flex-col gap-2">
          {/* While a new search/filter/sort/page is in flight, keepPreviousData
              still shows the prior rows — dim and disable them so the list (and
              destructive row actions) can't be acted on as if current. */}
          <ul
            className={cn(
              'flex flex-col gap-2 transition-opacity',
              usersQuery.isPlaceholderData && 'pointer-events-none opacity-50',
            )}
          >
            {data?.items.map(user => (
              <li
                key={user.sub}
                className="rounded-lg border border-bench-border bg-bench-card transition-shadow duration-150 hover:shadow-sm"
              >
                <div className="flex items-center gap-3 px-4 py-3">
                  <button
                    type="button"
                    onClick={() => toggle(user.sub)}
                    aria-expanded={expanded.has(user.sub)}
                    aria-label={expanded.has(user.sub) ? 'Collapse instances' : 'Expand instances'}
                    className="group flex min-w-0 flex-1 cursor-pointer items-center gap-3 text-left"
                  >
                    {expanded.has(user.sub) ? (
                      <ChevronDown className="size-4 shrink-0 text-bench-ink/40 transition-colors group-hover:text-bench-accent" />
                    ) : (
                      <ChevronRight className="size-4 shrink-0 text-bench-ink/40 transition-colors group-hover:text-bench-accent" />
                    )}
                    <span className="flex min-w-0 flex-col">
                      <Text variant="bodyEmphasis" className="truncate text-[14px]">
                        {user.email}
                      </Text>
                      {user.lastActiveAt && (
                        <Text variant="body" className="text-[12px] text-bench-ink/50">
                          active {formatRelativePast(user.lastActiveAt, now)}
                        </Text>
                      )}
                    </span>
                  </button>
                  <RoleBadge role={user.role} isAdmin={user.isAdmin} />
                  <Text variant="body" className="w-16 text-right text-[13px] text-bench-ink/70">
                    {user.labCount} {user.labCount === 1 ? 'lab' : 'labs'}
                  </Text>
                  <Text
                    variant="body"
                    className={cn(
                      'w-20 text-right text-[13px]',
                      user.runningInstances.length > 0 ? 'font-semibold text-bench-live' : 'text-bench-ink/40',
                    )}
                  >
                    {user.runningInstances.length} running
                  </Text>
                  <button
                    type="button"
                    // Carry the list's representative email so the detail heading
                    // matches the list and never falls back to the raw sub.
                    onClick={() => void navigate(`/admin/users/${user.sub}`, { state: { email: user.email } })}
                    className="group/see inline-flex shrink-0 cursor-pointer items-center gap-1.5 rounded-full border border-bench-border px-3.5 py-1.5 text-bench-ink/70 transition-colors hover:border-bench-accent hover:bg-bench-accent/5 hover:text-bench-accent"
                  >
                    <Text variant="cardBadge" className="text-current">
                      See labs
                    </Text>
                    <ArrowRight className="size-3.5 transition-transform group-hover/see:translate-x-0.5" />
                  </button>
                </div>
                {expanded.has(user.sub) && (
                  <RunningInstanceList
                    instances={user.runningInstances}
                    now={now}
                    onDestroy={setPendingDestroy}
                    destroyingId={destroy.isPending ? destroy.variables?.id : undefined}
                  />
                )}
              </li>
            ))}
          </ul>
          <div className="flex justify-end pt-1">
            <Pager
              page={data?.page ?? page}
              pageSize={data?.pageSize ?? 20}
              total={data?.total ?? 0}
              onPage={setPage}
              busy={usersQuery.isFetching}
            />
          </div>
        </div>
      )}

      <ConfirmDialog
        open={pendingDestroy !== null}
        onOpenChange={open => {
          if (!open) setPendingDestroy(null);
        }}
        title="Destroy instance"
        confirmLabel="Destroy"
        destructive
        confirmPending={destroy.isPending}
        onConfirm={() => {
          if (pendingDestroy) {
            destroy.mutate(pendingDestroy);
          }
        }}
      >
        <Text variant="body" className="text-[14px] text-bench-ink/70">
          This will tear down the running instance on “{pendingDestroy?.labName}”. The user will lose access to it.
        </Text>
      </ConfirmDialog>
    </div>
  );
};

// The user's running instances, rendered from the list payload (no fetch).
const RunningInstanceList = ({
  instances,
  now,
  onDestroy,
  destroyingId,
}: {
  instances: AdminInstanceRow[];
  now: Date;
  onDestroy: (instance: AdminInstanceRow) => void;
  destroyingId: string | undefined;
}) => {
  if (instances.length === 0) {
    return (
      <div className="border-t border-bench-border px-4 py-3 pl-10">
        <Text variant="body" className="text-[13px] text-bench-ink/50">
          No running instances.
        </Text>
      </div>
    );
  }

  return (
    <ul className="flex flex-col divide-y divide-bench-border border-t border-bench-border">
      {instances.map(instance => (
        <li key={instance.id} className="flex items-center gap-4 px-4 py-3 pl-10">
          <Text variant="body" className="min-w-0 flex-1 truncate text-[14px]">
            {instance.labName}
          </Text>
          <Text variant="body" className="text-[13px] text-bench-ink/50">
            {formatElapsed(instance.createdAt, now)}
          </Text>
          {instance.instanceUrl && (
            <a
              href={instance.instanceUrl}
              target="_blank"
              rel="noreferrer"
              className="flex items-center gap-1 text-bench-accent hover:underline"
            >
              <ExternalLink className="size-3.5" />
              <Text variant="body" className="text-[13px] text-current">
                Open
              </Text>
            </a>
          )}
          <CtaButton
            variant="outlineDark"
            className="border-bench-warn px-3 py-1.5 text-[13px] text-bench-warn hover:bg-bench-warn/5"
            disabled={destroyingId === instance.id}
            onClick={() => onDestroy(instance)}
          >
            Destroy
          </CtaButton>
        </li>
      ))}
    </ul>
  );
};
