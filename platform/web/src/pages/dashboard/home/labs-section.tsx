import type { Lab } from '@arena/api/contract';
import * as Tabs from '@radix-ui/react-tabs';
import { useQuery } from '@tanstack/react-query';
import { useEffect, useMemo, useState } from 'react';
import { useLocation } from 'react-router-dom';
import { ArenaLabCard } from './arena-lab-card.js';
import { LabPreviewCard } from './lab-preview-card.js';
import { useLabFilters } from './use-lab-filters.js';
import { BenchCard } from '../../../components/bench/card.js';
import { FilterMultiChip } from '../../../components/bench/chip.js';
import { Text } from '../../../components/bench/text.js';
import { SearchInput } from '../../../components/ui/search-input.js';
import { api } from '../../../lib/api.js';
import { useOidc } from '../../../lib/oidc.js';

const tabTriggerClass =
  'cursor-pointer border-b-2 border-transparent px-2 pb-2 text-bench-ink/60 outline-none transition-colors hover:text-bench-ink data-[state=active]:border-bench-accent data-[state=active]:text-bench-ink';

const Note = ({ children }: { children: string }) => (
  <BenchCard className="rounded-[4px] border-bench-border">
    <Text variant="body" className="text-bench-ink-muted">
      {children}
    </Text>
  </BenchCard>
);

const LabGrid = ({ labs }: { labs: Lab[] }) => (
  <div className="grid grid-cols-1 gap-6 md:grid-cols-2 lg:grid-cols-3">
    {labs.map(lab => (
      <LabPreviewCard key={lab.id} lab={lab} />
    ))}
  </div>
);

export const LabsSection = () => {
  const location = useLocation();
  const oidc = useOidc();
  const isUserLoggedIn = oidc.isUserLoggedIn;
  const currentUserSub = oidc.isUserLoggedIn ? oidc.decodedIdToken.sub : null;
  const labsQuery = useQuery({
    queryKey: ['labs'],
    queryFn: () => api.labsList(),
    enabled: isUserLoggedIn,
  });
  const arenaLabsQuery = useQuery({
    queryKey: ['arenaLabs'],
    queryFn: () => api.arenaLabsList(),
    enabled: isUserLoggedIn,
  });
  const myLabs = labsQuery.data;
  const arenaLabs = arenaLabsQuery.data;

  useEffect(() => {
    if (location.hash === '#our-labs') {
      document.getElementById('our-labs')?.scrollIntoView({ behavior: 'smooth' });
    }
  }, [location.hash]);

  // Derive filter options from both lists so the shared chips cover every value
  // present in either tab.
  const allLabs = useMemo(() => [...(arenaLabs ?? []), ...(myLabs ?? [])], [arenaLabs, myLabs]);

  const {
    levelOptions,
    themeOptions,
    frameworkOptions,
    levelSel,
    setLevelSel,
    themeSel,
    setThemeSel,
    frameworkSel,
    setFrameworkSel,
    matchesFilters,
  } = useLabFilters(allLabs);

  const [labSearch, setLabSearch] = useState('');
  const term = labSearch.trim().toLowerCase();
  // Name search composes with the Level/Theme/Framework chips, applied to both
  // tabs. Filtering is in-memory, so no debounce/server round-trip is needed.
  const visible = <T extends Lab>(labs: T[] | undefined): T[] =>
    (labs ?? []).filter(matchesFilters).filter(lab => term === '' || lab.name.toLowerCase().includes(term));
  const myFiltered = visible(myLabs);
  const arenaFiltered = visible(arenaLabs);

  // Map each template id → the caller's existing copy, so an ARENA card that's
  // already been used shows that copy's status and links to it (no re-clone).
  // Scoped to the signed-in user: an admin's labsList returns every user's
  // labs, so without this filter another user's clone could mark a template as
  // already-used (or hide the admin's own copy).
  const cloneByTemplate = useMemo(() => {
    const map = new Map<string, Lab>();
    for (const lab of myLabs ?? []) {
      if (lab.clonedFrom && lab.ownerSub === currentUserSub) map.set(lab.clonedFrom, lab);
    }
    return map;
  }, [myLabs, currentUserSub]);

  return (
    <section id="our-labs" className="flex flex-col scroll-mt-6">
      <Tabs.Root defaultValue="mine" className="flex flex-col gap-6">
        <div className="flex flex-wrap items-end justify-between gap-3 border-b border-bench-border">
          <Tabs.List className="flex gap-6">
            <Tabs.Trigger value="arena" className={tabTriggerClass}>
              <Text variant="tab" className="text-current">
                ARENA Labs
              </Text>
            </Tabs.Trigger>
            <Tabs.Trigger value="mine" className={tabTriggerClass}>
              <Text variant="tab" className="text-current">
                My Labs
              </Text>
            </Tabs.Trigger>
          </Tabs.List>
          <div className="flex flex-wrap items-center gap-2 pb-2">
            <SearchInput
              value={labSearch}
              onChange={setLabSearch}
              placeholder="Search labs…"
              ariaLabel="Search labs by name"
              className="w-[220px]"
              inputClassName="h-10 text-[13px]"
            />
            <FilterMultiChip label="Level" options={levelOptions} selected={levelSel} onChange={setLevelSel} />
            <FilterMultiChip label="Theme" options={themeOptions} selected={themeSel} onChange={setThemeSel} />
            <FilterMultiChip
              label="Framework"
              options={frameworkOptions}
              selected={frameworkSel}
              onChange={setFrameworkSel}
            />
          </div>
        </div>

        <Tabs.Content value="arena" className="outline-none">
          {!isUserLoggedIn ? (
            <Note>Sign in to use curated ARENA labs.</Note>
          ) : arenaLabsQuery.isPending ? (
            <Text variant="body" className="text-bench-ink-muted">
              Loading…
            </Text>
          ) : arenaLabsQuery.isError ? (
            <Text variant="body" className="text-bench-warn">
              Failed to load ARENA labs: {arenaLabsQuery.error.message}
            </Text>
          ) : arenaLabs && arenaLabs.length === 0 ? (
            <Note>No ARENA labs are published yet.</Note>
          ) : arenaFiltered.length === 0 ? (
            <Note>No ARENA labs match your search or filters.</Note>
          ) : (
            <div className="grid grid-cols-1 gap-6 md:grid-cols-2 lg:grid-cols-3">
              {arenaFiltered.map(lab => (
                <ArenaLabCard key={lab.id} lab={lab} clone={cloneByTemplate.get(lab.id) ?? null} />
              ))}
            </div>
          )}
        </Tabs.Content>

        <Tabs.Content value="mine" className="outline-none">
          {!isUserLoggedIn ? (
            <Note>Sign in to see your labs. Configure a lab above and hit Generate to get started.</Note>
          ) : labsQuery.isPending ? (
            <Text variant="body" className="text-bench-ink-muted">
              Loading…
            </Text>
          ) : labsQuery.isError ? (
            <Text variant="body" className="text-bench-warn">
              Failed to load labs: {labsQuery.error.message}
            </Text>
          ) : myLabs && myLabs.length === 0 ? (
            <Note>No labs yet. Generate your first one above.</Note>
          ) : myFiltered.length === 0 ? (
            <Note>No labs match your search or filters.</Note>
          ) : (
            <LabGrid labs={myFiltered} />
          )}
        </Tabs.Content>
      </Tabs.Root>
    </section>
  );
};
