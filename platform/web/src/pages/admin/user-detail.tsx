import type { Lab, LabSortField, SortOrder } from '@arena/api/contract';
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowDown, ArrowLeft, ArrowUp, Star } from 'lucide-react';
import { useEffect, useState } from 'react';
import { Link, useLocation, useParams } from 'react-router-dom';
import { toast } from 'sonner';
import { Chip } from './chip.js';
import { Pager } from './pager.js';
import { LabStatusBadge } from '../../components/bench/badge.js';
import { Text } from '../../components/bench/text.js';
import { ConfirmDialog } from '../../components/ui/confirm-dialog.js';
import { SearchInput } from '../../components/ui/search-input.js';
import { api } from '../../lib/api.js';
import { cn } from '../../lib/cn.js';
import { formatRelativePast } from '../../lib/format-relative.js';
import { useDebouncedValue } from '../../lib/use-debounced-value.js';
import { useNow } from '../../lib/use-now.js';
import { frameworkLabel, labLevel } from '../dashboard/home/lab-display.js';

export const AdminUserDetail = () => {
  const { sub = '' } = useParams();
  const now = useNow(60_000);
  const queryClient = useQueryClient();
  const [page, setPage] = useState(1);
  const [searchInput, setSearchInput] = useState('');
  const search = useDebouncedValue(searchInput, 250);
  const [sort, setSort] = useState<LabSortField>('createdAt');
  const [order, setOrder] = useState<SortOrder>('desc');
  // The lab awaiting publish confirmation, or null when no dialog is open.
  const [pendingPublish, setPendingPublish] = useState<Lab | null>(null);

  // Reset to the first page whenever the (debounced) search or sort changes.
  useEffect(() => setPage(1), [search, sort, order]);

  const labsQuery = useQuery({
    queryKey: ['admin', 'userLabs', sub, page, search, sort, order],
    queryFn: () => api.adminUserLabs(sub, { page, search, sort, order }),
    placeholderData: keepPreviousData,
  });

  const setGlobal = useMutation({
    mutationFn: ({ labId, isGlobal }: { labId: string; isGlobal: boolean }) => api.adminSetLabGlobal(labId, isGlobal),
    onSuccess: updated => {
      // Refresh the labs list, the user summaries, and the dashboard catalog.
      void queryClient.invalidateQueries({ queryKey: ['admin', 'userLabs', sub] });
      void queryClient.invalidateQueries({ queryKey: ['admin', 'users'] });
      void queryClient.invalidateQueries({ queryKey: ['arenaLabs'] });
      toast.success(
        updated.isGlobal ? `“${updated.name}” added to ARENA Labs` : `“${updated.name}” removed from ARENA Labs`,
      );
    },
    onError: (error: Error) => toast.error(`Couldn't update lab: ${error.message}`),
    // Close the publish confirm dialog only once the request settles, so it stays
    // open (showing the disabled/pending confirm button) while the call is in flight.
    onSettled: () => setPendingPublish(null),
  });

  const data = labsQuery.data;
  // Prefer the representative email passed from the users list (consistent with
  // what that list shows). Fall back to a lab's email, then the raw sub, for
  // deep-links where there's no navigation state.
  const locationState: unknown = useLocation().state;
  const navEmail =
    locationState &&
    typeof locationState === 'object' &&
    'email' in locationState &&
    typeof locationState.email === 'string'
      ? locationState.email
      : undefined;
  const email = navEmail ?? data?.items[0]?.ownerEmail ?? sub;

  // Publish is guarded by a confirm dialog; un-publish is immediate.
  const onToggleGlobal = (lab: Lab) => {
    if (lab.isGlobal) {
      setGlobal.mutate({ labId: lab.id, isGlobal: false });
    } else {
      setPendingPublish(lab);
    }
  };

  return (
    <div className="mx-auto flex w-full max-w-[1100px] flex-col gap-6 px-4 py-4">
      <Link to="/admin" className="flex items-center gap-1.5 text-bench-ink/60 hover:text-bench-ink">
        <ArrowLeft className="size-4" />
        <Text variant="body" className="text-[13px] text-current">
          Back to users
        </Text>
      </Link>

      <div className="flex flex-col gap-1">
        <Text variant="sectionHeading">{email}</Text>
        {data && (
          <Text variant="body" className="text-[13px] text-bench-ink/50">
            {data.total} {data.total === 1 ? 'lab' : 'labs'}
          </Text>
        )}
      </div>

      <div className="flex flex-wrap items-center justify-between gap-3">
        <SearchInput
          value={searchInput}
          onChange={setSearchInput}
          placeholder="Search labs…"
          ariaLabel="Search labs by name"
          className="w-[260px]"
          inputClassName="h-10 text-[13px]"
        />
        <div className="flex items-center gap-2">
          <Text variant="cardBadge" className="text-bench-ink/40">
            Sort
          </Text>
          <Chip label="Created" active={sort === 'createdAt'} onClick={() => setSort('createdAt')} />
          <Chip label="Updated" active={sort === 'updatedAt'} onClick={() => setSort('updatedAt')} />
          <button
            type="button"
            onClick={() => setOrder(current => (current === 'desc' ? 'asc' : 'desc'))}
            aria-label={order === 'desc' ? 'Sort descending (newest first)' : 'Sort ascending (oldest first)'}
            className="flex cursor-pointer items-center gap-1 rounded-full border border-bench-border px-3 py-1.5 text-bench-ink/70 transition-colors hover:border-bench-accent hover:text-bench-accent"
          >
            {order === 'desc' ? <ArrowDown className="size-3.5" /> : <ArrowUp className="size-3.5" />}
            <Text variant="cardBadge" className="text-current">
              {order === 'desc' ? 'Newest' : 'Oldest'}
            </Text>
          </button>
        </div>
      </div>

      {labsQuery.isPending ? (
        <Text variant="body" className="text-bench-ink/60">
          Loading labs…
        </Text>
      ) : labsQuery.isError ? (
        <Text variant="body" className="text-bench-warn">
          Failed to load labs: {labsQuery.error.message}
        </Text>
      ) : data && data.items.length === 0 ? (
        <Text variant="body" className="text-bench-ink/60">
          {search ? `No labs match “${search}”.` : 'This user has no labs.'}
        </Text>
      ) : (
        <div className="flex flex-col gap-2">
          {/* Dim/disable while a new search/sort/page is in flight (keepPreviousData
              keeps the prior rows visible) so actions can't hit stale rows. */}
          <ul
            className={cn(
              'flex flex-col gap-2 transition-opacity',
              labsQuery.isPlaceholderData && 'pointer-events-none opacity-50',
            )}
          >
            {data?.items.map(lab => (
              <li
                key={lab.id}
                className="flex items-center gap-4 rounded-lg border border-bench-border bg-bench-card px-4 py-3 transition-shadow duration-150 hover:shadow-sm"
              >
                <Link
                  to={`/labs/${lab.id}`}
                  className="flex min-w-0 flex-1 cursor-pointer flex-col gap-1 rounded transition-opacity hover:opacity-70"
                >
                  <Text variant="bodyEmphasis" className="truncate text-[14px]">
                    {lab.name}
                  </Text>
                  <Text variant="body" className="text-[12px] uppercase text-bench-ink/50">
                    {labLevel(lab)} · {frameworkLabel(lab)} · updated {formatRelativePast(lab.updatedAt, now)}
                  </Text>
                </Link>
                <LabStatusBadge status={lab.status} live={lab.live} />
                <button
                  type="button"
                  onClick={() => onToggleGlobal(lab)}
                  disabled={setGlobal.isPending}
                  aria-pressed={lab.isGlobal}
                  className={cn(
                    'flex cursor-pointer items-center gap-1.5 rounded-full border px-3 py-1.5 transition-colors disabled:cursor-not-allowed disabled:opacity-50',
                    lab.isGlobal
                      ? 'border-bench-accent bg-bench-accent/10 text-bench-accent'
                      : 'border-bench-border text-bench-ink/60 hover:border-bench-accent hover:text-bench-accent',
                  )}
                >
                  <Star className={cn('size-3.5', lab.isGlobal && 'fill-current')} />
                  <Text variant="cardBadge" className="text-current">
                    {lab.isGlobal ? 'Global' : 'Make global'}
                  </Text>
                </button>
              </li>
            ))}
          </ul>
          <div className="flex justify-end pt-1">
            <Pager
              page={data?.page ?? page}
              pageSize={data?.pageSize ?? 20}
              total={data?.total ?? 0}
              onPage={setPage}
              busy={labsQuery.isFetching}
            />
          </div>
        </div>
      )}

      <ConfirmDialog
        open={pendingPublish !== null}
        onOpenChange={open => {
          if (!open) setPendingPublish(null);
        }}
        title="Publish to ARENA Labs"
        confirmLabel="Publish"
        confirmPending={setGlobal.isPending}
        onConfirm={() => {
          if (pendingPublish) {
            setGlobal.mutate({ labId: pendingPublish.id, isGlobal: true });
          }
        }}
      >
        <Text variant="body" className="text-[14px] text-bench-ink/70">
          “{pendingPublish?.name}” will be visible and launchable by every user under the ARENA Labs catalog.
        </Text>
      </ConfirmDialog>
    </div>
  );
};
