import { type Catalog, POLICY_ERRORS, QuotaErrorDetailsSchema } from '@arena/api/contract';
import { useMutation } from '@tanstack/react-query';
import { type ReactNode, useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { toast } from 'sonner';
import { fittingSize, type FixKind, VULN_SECTION_ID } from './refine-lab-errors.js';
import {
  clampLabWideSelection,
  makeEnabledLevel,
  patchItem,
  restampDifficulty,
  setManySelected as setManySelectedIn,
  toggleItem as toggleItemSelection,
} from './refine-lab-selection.js';
import { useSpecValidation } from './use-spec-validation.js';
import { BenchCheckbox } from '../../components/bench/checkbox.js';
import { SelectChip } from '../../components/bench/chip.js';
import { Chevron, CollapsibleCard } from '../../components/bench/collapsible-card.js';
import { CtaButton } from '../../components/bench/cta-button.js';
import { CoverageRadar } from '../../components/bench/radar-coverage.js';
import { Text } from '../../components/bench/text.js';
import { Input } from '../../components/ui/input.js';
import { UpgradeDialog, type UpgradeReason } from '../../components/upgrade-dialog.js';
import { api, errorCode, errorDetails } from '../../lib/api.js';
import { cn } from '../../lib/cn.js';
import { useOidc } from '../../lib/oidc.js';
import {
  authRequiringExploitIds,
  buildRadarAxes,
  buildRefineSections,
  buildSpecFromSelection,
  buildVulnGroups,
  LEVELS,
  LEVEL_WEIGHT,
  type CatalogGroup,
  type CatalogSection,
  type ItemState,
  type Level,
  type RadarAxis,
  type Selection,
} from '../../lib/refine-lab-data.js';
import { useCatalog } from '../../lib/use-catalog.js';
import { useLoginGate } from '../../lib/use-login-gate.js';
import { useMe } from '../../lib/use-me.js';
import {
  DIFFICULTY_LABELS,
  DIFFICULTY_OPTIONS,
  FRAMEWORK_LABELS,
  FRAMEWORK_OPTIONS,
  maxSizeFor,
  THEME_OPTIONS,
} from '../../lib/wizard-config.js';
import { persistRefine, persistRefineAsWizard, takePersistedRefine } from '../../lib/wizard-stash.js';

type ThemeOption = (typeof THEME_OPTIONS)[number];
type FrameworkOption = (typeof FRAMEWORK_OPTIONS)[number];
type OpenById = Record<string, boolean>;

const LEVEL_GRID = 'grid w-[240px] shrink-0 grid-cols-4';

const ADDITIONAL_ID = 'additional-config';

const allItems = (section: CatalogSection) => section.groups.flatMap(group => group.items);

const initialSelection = (sections: readonly CatalogSection[]): Selection =>
  Object.fromEntries(
    sections.flatMap(section =>
      allItems(section).map(item => [item.id, { selected: item.selected, level: item.level }] as const),
    ),
  );

const itemLevelsById = (sections: readonly CatalogSection[]): Map<string, readonly Level[]> =>
  new Map(sections.flatMap(section => allItems(section).map(item => [item.id, item.levels] as const)));

const initialGroupsOpen = (sections: readonly CatalogSection[]): OpenById =>
  Object.fromEntries(sections.flatMap(section => section.groups.map(group => [group.id, group.defaultExpanded])));

const selectAllState = (ids: string[], selection: Selection): boolean | 'indeterminate' => {
  const selected = ids.filter(id => selection[id]?.selected).length;
  if (selected === 0) return false;
  if (selected === ids.length) return true;
  return 'indeterminate';
};

const RefineLabMessage = ({ children }: { children: ReactNode }) => (
  <div className="-m-6 flex h-[calc(100dvh_-_65px)] items-center justify-center px-10">
    <Text variant="body" className="text-bench-ink-muted">
      {children}
    </Text>
  </div>
);

export const RefineLab = () => {
  const { data: catalog, isLoading, isError } = useCatalog();
  if (isLoading) {
    return <RefineLabMessage>Loading the capability catalog…</RefineLabMessage>;
  }
  if (isError || !catalog) {
    return <RefineLabMessage>Couldn&apos;t load the capability catalog. Please refresh.</RefineLabMessage>;
  }
  return (
    <RefineLabView
      sections={buildRefineSections(catalog.taxonomy)}
      vulnGroups={buildVulnGroups(catalog.taxonomy)}
      radarAxes={buildRadarAxes(catalog.taxonomy, new Set(), authRequiringExploitIds(catalog.constraints))}
      catalog={catalog}
    />
  );
};

type RefineLabViewProps = {
  sections: readonly CatalogSection[];
  vulnGroups: readonly CatalogGroup[];
  radarAxes: readonly RadarAxis[];
  catalog: Catalog;
};

const RefineLabView = ({ sections, vulnGroups, radarAxes, catalog }: RefineLabViewProps) => {
  const [selection, setSelection] = useState<Selection>(() => initialSelection(sections));
  const [difficulty, setDifficulty] = useState<Level>('L2');
  const [theme, setTheme] = useState<ThemeOption>('ecommerce');
  const [framework, setFramework] = useState<FrameworkOption>('express');
  const [labName, setLabName] = useState('');
  const [sectionsOpen, setSectionsOpen] = useState<OpenById>(() =>
    Object.fromEntries([...sections.map(section => [section.id, true] as const), [ADDITIONAL_ID, true]]),
  );
  const [groupsOpen, setGroupsOpen] = useState<OpenById>(() => initialGroupsOpen(sections));
  const [upgrade, setUpgrade] = useState<{
    reason: UpgradeReason;
    labLimit?: number | undefined;
    difficulty?: string | undefined;
  } | null>(null);

  const navigate = useNavigate();
  const { runGated } = useLoginGate();
  const { isUserLoggedIn } = useOidc();
  const { data: me } = useMe();
  const maxLabWideLevel: Level = me?.isAdmin ? 'L4' : maxSizeFor(me?.role ?? 'free');

  const levelsById = useMemo(() => itemLevelsById(sections), [sections]);

  useEffect(() => {
    setSelection(prev => clampLabWideSelection(prev, maxLabWideLevel));
  }, [maxLabWideLevel]);

  useEffect(() => {
    if (isUserLoggedIn && me === undefined) return;
    const restored = takePersistedRefine(levelsById);
    if (!restored) return;
    if (restored.selection)
      setSelection(prev => clampLabWideSelection({ ...prev, ...restored.selection }, maxLabWideLevel));
    if (restored.difficulty) setDifficulty(restored.difficulty);
    if (restored.theme) setTheme(restored.theme);
    if (restored.framework) setFramework(restored.framework);
    if (restored.name !== undefined) setLabName(restored.name);
  }, [levelsById, isUserLoggedIn, me, maxLabWideLevel]);

  const exploitCount = vulnGroups.reduce(
    (sum, group) => sum + group.items.filter(item => selection[item.id]?.selected).length,
    0,
  );
  const fallbackName = `Custom lab — ${exploitCount} ${exploitCount === 1 ? 'vuln' : 'vulns'}`;

  const config = useMemo(
    () => buildSpecFromSelection(vulnGroups, selection, { theme, backend: framework }),
    [vulnGroups, selection, theme, framework],
  );

  const generate = useMutation({
    mutationFn: async () => {
      const lab = await api.labsCreate({ name: labName.trim() || fallbackName, config });
      await api.labsBuild(lab.id);
      return lab;
    },
    onSuccess: lab => {
      toast.success('Lab generation started');
      void navigate(`/labs/${lab.id}`);
    },
    onError: (err: Error) => {
      const code = errorCode(err);
      if (code === POLICY_ERRORS.labLimit) {
        const details = QuotaErrorDetailsSchema.safeParse(errorDetails(err)).data;
        setUpgrade({ reason: 'lab-limit', labLimit: details?.limit });
        return;
      }
      if (code === POLICY_ERRORS.labSizeTooLarge) {
        toast.error('This lab size is over the budget for your plan — lower the scale or upgrade.');
        return;
      }
      toast.error(`Generation failed: ${err.message}`);
    },
  });

  const setItem = (id: string, next: Partial<ItemState>) => setSelection(prev => patchItem(prev, id, next));

  const applyFix = (fix: FixKind) => {
    if (fix === 'enableAuth') {
      setItem('identity/auth-strength', { selected: true, level: 'L1' });
      return;
    }
    if (fix === 'chooseVulns') {
      setSectionsOpen(prev => ({ ...prev, [VULN_SECTION_ID]: true }));
      document.getElementById(`section-${VULN_SECTION_ID}`)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
      return;
    }
    const fit = fittingSize(catalog.bands, exploitCount);
    if (fit && LEVELS.indexOf(fit.level) <= LEVELS.indexOf(maxLabWideLevel)) {
      setItem('scale/enumerated-routes', { selected: true, level: fit.level });
    }
  };

  const enabledLevel = makeEnabledLevel(difficulty, levelsById);
  const toggleItem = (id: string) => setSelection(prev => toggleItemSelection(prev, id, enabledLevel));
  const setManySelected = (ids: string[], selected: boolean) =>
    setSelection(prev => setManySelectedIn(prev, ids, selected, enabledLevel));

  const applyDifficulty = (level: Level) => {
    setDifficulty(level);
    setSelection(prev => restampDifficulty(prev, vulnGroups, level));
  };

  const { errors, warnings, unavailable } = useSpecValidation(
    catalog,
    config,
    exploitCount,
    sections,
    setSelection,
    maxLabWideLevel,
  );
  const canGenerate = errors.length === 0 && !generate.isPending;

  const radarLabels = radarAxes.map(axis => axis.label);
  const radarValues = radarAxes.map(axis => {
    const selected = axis.itemIds.filter(id => selection[id]?.selected);
    if (selected.length === 0) return 0;
    const total = selected.reduce((sum, id) => sum + LEVEL_WEIGHT[selection[id]?.level ?? LEVELS[0]], 0);
    return total / selected.length;
  });

  const radarPicks = radarAxes.map(axis =>
    axis.isExploit ? (axis.itemIds.find(id => selection[id]?.selected) ?? null) : null,
  );
  const homeRadarValues = radarAxes.map((axis, index) => {
    const pick = radarPicks[index];
    if (!axis.isExploit) return radarValues[index] ?? 0;
    return pick ? LEVEL_WEIGHT[selection[pick]?.level ?? LEVELS[0]] : 0;
  });
  const dropsExtraExploitPicks = radarAxes.some(
    axis => axis.isExploit && axis.itemIds.filter(id => selection[id]?.selected).length > 1,
  );

  return (
    <div className="-m-6 flex h-[calc(100dvh_-_65px)] flex-col gap-8 overflow-hidden px-10 pt-2.5">
      {/* Title row mirrors the cards row below (flex-1 content + fixed-width
          chart spacer) so the Generate Lab button's right edge lines up with
          the right edge of the section cards underneath. CHART_SLOT must stay
          identical to the spacer + chart widths below. */}
      <div className="flex shrink-0 items-start gap-8">
        <div className="flex min-w-0 flex-1 flex-col gap-4">
          <button
            type="button"
            className="flex w-fit items-center hover:underline"
            onClick={() => {
              persistRefineAsWizard(radarAxes, homeRadarValues, radarPicks, theme, framework, dropsExtraExploitPicks);
              void navigate('/dashboard');
            }}
          >
            <Text variant="mono">{'< Back'}</Text>
          </button>
          <div className="flex items-end justify-between gap-4">
            <h1 className="m-0 leading-none">
              <Text variant="displayHeroSans">Refine your lab.</Text>
            </h1>
            <CtaButton
              variant="primaryPill"
              className="shrink-0 px-6 py-2.5 text-[16px]"
              disabled={!canGenerate}
              onClick={() =>
                runGated(
                  () => generate.mutate(),
                  () => persistRefine({ selection, difficulty, theme, framework, name: labName }),
                )
              }
            >
              {generate.isPending ? 'Generating…' : 'Generate Lab'}
            </CtaButton>
          </div>
          {(errors.length > 0 || warnings.length > 0) && (
            <div className="flex flex-col gap-1">
              {errors.map(({ message, fix }) => (
                <div key={message} className="flex flex-wrap items-center gap-x-2">
                  <Text variant="body" className="text-[13px] text-bench-warn">
                    {message}
                  </Text>
                  {fix && (
                    <button
                      type="button"
                      onClick={() => applyFix(fix.kind)}
                      className="rounded-full border border-bench-accent px-2.5 py-0.5 text-[12px] font-medium text-bench-accent transition-colors hover:bg-bench-accent hover:text-bench-on-accent"
                    >
                      {fix.label}
                    </button>
                  )}
                </div>
              ))}
              {warnings.map(warning => (
                <Text key={warning} variant="body" className="text-[13px] text-bench-ink-muted">
                  Heads up: {warning}
                </Text>
              ))}
            </div>
          )}
        </div>
        <div className="w-[clamp(460px,(100vw_-_112px)/4,480px)] shrink-0" aria-hidden />
      </div>

      <div className="flex min-h-0 flex-1 gap-8">
        <div className="flex min-h-0 min-w-0 flex-1 flex-col gap-6 overflow-y-auto pb-10 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
          {sections.map(section => (
            <SectionCard
              key={section.id}
              id={`section-${section.id}`}
              section={section}
              selection={selection}
              unavailable={unavailable}
              open={sectionsOpen[section.id] ?? true}
              groupsOpen={groupsOpen}
              onToggleOpen={() => setSectionsOpen(prev => ({ ...prev, [section.id]: !prev[section.id] }))}
              onToggleGroup={groupId => setGroupsOpen(prev => ({ ...prev, [groupId]: !prev[groupId] }))}
              onToggleItem={toggleItem}
              onSelectLevel={(id, level) => setItem(id, { selected: true, level })}
              maxLevel={section.id === VULN_SECTION_ID ? 'L4' : maxLabWideLevel}
              onSelectAll={selected =>
                setManySelected(
                  allItems(section)
                    .map(item => item.id)
                    .filter(id => !unavailable.has(id)),
                  selected,
                )
              }
            />
          ))}
          <AdditionalConfig
            open={sectionsOpen[ADDITIONAL_ID] ?? true}
            onToggleOpen={() => setSectionsOpen(prev => ({ ...prev, [ADDITIONAL_ID]: !prev[ADDITIONAL_ID] }))}
            name={labName}
            onNameChange={setLabName}
            namePlaceholder={fallbackName}
            difficulty={difficulty}
            onDifficultyChange={applyDifficulty}
            theme={theme}
            onThemeChange={setTheme}
            framework={framework}
            onFrameworkChange={setFramework}
          />
        </div>
        <div className="w-[clamp(460px,(100vw_-_112px)/4,480px)] shrink-0" aria-hidden />
      </div>

      {/* The chart is fixed-positioned, so this in-flow spacer (above) reserves
          its slot and keeps the cards from sliding under it. Both share one
          CHART_SLOT width: clamp(min, preferred, max).
          • preferred 112px = page padding (px-10 ×2 = 80px) + column gap
            (gap-8 = 32px), i.e. one quarter of the content row.
          • min 460 / max 480 keep the chart from rendering too small or too
            large — tune these two numbers to taste (keep all three CHART_SLOT
            widths in sync). Hidden below lg, where the fixed chart would overlap. */}
      <div className="pointer-events-none fixed right-10 top-1/2 w-[clamp(460px,(100vw_-_112px)/4,480px)] -translate-y-1/2 px-4 max-lg:hidden">
        <CoverageRadar values={radarValues} labels={radarLabels} size={440} responsive />
      </div>

      <UpgradeDialog
        open={upgrade !== null}
        onOpenChange={open => !open && setUpgrade(null)}
        reason={upgrade?.reason ?? 'lab-limit'}
        labLimit={upgrade?.labLimit}
        difficulty={upgrade?.difficulty}
        onSubmit={async values => {
          await api.premiumRequest(values);
        }}
      />
    </div>
  );
};

type SectionCardProps = {
  id: string;
  section: CatalogSection;
  selection: Selection;
  unavailable: ReadonlyMap<string, string>;
  open: boolean;
  groupsOpen: OpenById;
  onToggleOpen: () => void;
  onToggleGroup: (groupId: string) => void;
  onToggleItem: (id: string) => void;
  onSelectLevel: (id: string, level: Level) => void;
  onSelectAll: (selected: boolean) => void;
  maxLevel: Level;
};

const SectionCard = ({
  id,
  section,
  selection,
  unavailable,
  open,
  groupsOpen,
  onToggleOpen,
  onToggleGroup,
  onToggleItem,
  onSelectLevel,
  onSelectAll,
  maxLevel,
}: SectionCardProps) => {
  const sectionIds = allItems(section)
    .map(item => item.id)
    .filter(itemId => !unavailable.has(itemId));
  const selectAll = selectAllState(sectionIds, selection);

  return (
    <CollapsibleCard id={id} title={section.title} open={open} onToggleOpen={onToggleOpen}>
      <Text variant="body" className="max-w-2xl pl-7 text-[14px] leading-relaxed text-bench-ink-muted">
        {section.description}
      </Text>

      <div className="mt-5 flex items-center justify-between border-b border-bench-rule/40 py-2.5 pl-3 pr-1">
        <label className="flex cursor-pointer items-center gap-3">
          <BenchCheckbox checked={selectAll} onCheckedChange={onSelectAll} aria-label={`Select all ${section.title}`} />
          <Text variant="body" className="text-[14px] text-bench-ink-soft">
            Select all
          </Text>
        </label>
        <LevelHeader />
      </div>

      {section.collapsibleGroups
        ? section.groups.map(group => {
            const groupOpen = groupsOpen[group.id] ?? false;
            const selectedCount = group.items.filter(item => selection[item.id]?.selected).length;
            return (
              <div key={group.id} className="flex flex-col">
                <button
                  type="button"
                  onClick={() => onToggleGroup(group.id)}
                  className="flex w-full items-center gap-2 bg-bench-accent/[0.04] px-3 py-1.5 hover:bg-bench-accent/[0.08]"
                  aria-expanded={groupOpen}
                >
                  <Chevron open={groupOpen} className="size-4" />
                  <Text variant="body" className="text-[14px] font-medium text-bench-ink">
                    {group.title}
                  </Text>
                  <Text variant="body" className="text-[12px] text-bench-ink-muted">
                    {selectedCount}/{group.items.length}
                  </Text>
                </button>
                {groupOpen &&
                  group.items.map(item => (
                    <ItemRow
                      key={item.id}
                      name={item.name}
                      wstg={item.wstg}
                      wstgUrl={item.wstgUrl}
                      available={item.levels}
                      state={selection[item.id]}
                      disabledReason={unavailable.get(item.id)}
                      maxLevel={maxLevel}
                      onToggle={() => onToggleItem(item.id)}
                      onSelectLevel={level => onSelectLevel(item.id, level)}
                    />
                  ))}
              </div>
            );
          })
        : section.groups[0]?.items.map(item => (
            <ItemRow
              key={item.id}
              name={item.name}
              wstg={item.wstg}
              wstgUrl={item.wstgUrl}
              available={item.levels}
              state={selection[item.id]}
              disabledReason={unavailable.get(item.id)}
              maxLevel={maxLevel}
              onToggle={() => onToggleItem(item.id)}
              onSelectLevel={level => onSelectLevel(item.id, level)}
            />
          ))}
    </CollapsibleCard>
  );
};

type ItemRowProps = {
  name: string;
  wstg?: string | undefined;
  wstgUrl?: string | undefined;
  available: readonly Level[];
  state: ItemState | undefined;
  disabledReason?: string | undefined;
  maxLevel: Level;
  onToggle: () => void;
  onSelectLevel: (level: Level) => void;
};

const ItemRow = ({
  name,
  wstg,
  wstgUrl,
  available,
  state,
  disabledReason,
  maxLevel,
  onToggle,
  onSelectLevel,
}: ItemRowProps) => {
  const selected = state?.selected ?? false;
  const disabled = disabledReason !== undefined;
  return (
    <div className="flex items-center justify-between py-2 pl-3 pr-1" title={disabledReason}>
      <label className={cn('flex items-center gap-3', disabled ? 'cursor-not-allowed' : 'cursor-pointer')}>
        <BenchCheckbox checked={selected} onCheckedChange={onToggle} disabled={disabled} aria-label={name} />
        <Text variant="body" className={cn('text-[14px]', disabled ? 'text-bench-ink-muted' : 'text-bench-ink-soft')}>
          {name}
          {disabled && <span className="ml-2 text-[12px] text-bench-ink-muted">— {disabledReason}</span>}
        </Text>
        {wstg && <WstgTag wstg={wstg} url={wstgUrl} />}
      </label>
      <LevelSelect
        name={name}
        selected={selected}
        available={available}
        value={state?.level ?? available[0] ?? LEVELS[0]}
        disabled={disabled}
        maxLevel={maxLevel}
        onSelect={onSelectLevel}
      />
    </div>
  );
};

// The WSTG test the vuln maps to, shown next to its name. Links to the OWASP
// WSTG page authored on the capability yaml; stops the click from toggling the
// row's checkbox so opening the reference never selects the vuln.
const WstgTag = ({ wstg, url }: { wstg: string; url?: string | undefined }) => {
  const className = 'shrink-0 font-mono text-[11px] text-bench-ink-muted';
  if (!url) return <span className={className}>{wstg}</span>;
  return (
    <a
      href={url}
      target="_blank"
      rel="noreferrer"
      onClick={event => event.stopPropagation()}
      className={cn(className, 'underline decoration-dotted underline-offset-2 hover:text-bench-accent')}
      title={`OWASP WSTG — ${wstg}`}
    >
      {wstg}
    </a>
  );
};

const LevelHeader = () => (
  <div className={LEVEL_GRID}>
    {LEVELS.map(level => (
      <div key={level} className="flex justify-center">
        <Text variant="body" className="text-[13px] text-bench-ink-muted">
          {level}
        </Text>
      </div>
    ))}
  </div>
);

type LevelSelectProps = {
  name: string;
  selected: boolean;
  available: readonly Level[];
  value: Level;
  disabled?: boolean;
  maxLevel: Level;
  onSelect: (level: Level) => void;
};

const LevelSelect = ({ name, selected, available, value, disabled, maxLevel, onSelect }: LevelSelectProps) => (
  <div className={LEVEL_GRID} role="radiogroup" aria-label={`${name} level`}>
    {LEVELS.map(level => {
      const isAvailable = available.includes(level);
      if (!isAvailable) {
        return <span key={level} aria-hidden className="size-5" />;
      }
      const overPlan = LEVELS.indexOf(level) > LEVELS.indexOf(maxLevel);
      const cellDisabled = disabled || overPlan;
      const checked = selected && value === level;
      return (
        <div key={level} className="flex justify-center">
          {/* Picking a level also selects the item, so a greyed circle is a
              one-click enable + set. The dot is absolutely centred — Safari ignores
              flexbox on <button>, pushing it off-centre. */}
          <button
            type="button"
            role="radio"
            aria-checked={checked}
            aria-label={level}
            title={overPlan ? 'Premium — upgrade for deeper labs' : undefined}
            disabled={cellDisabled}
            onClick={() => onSelect(level)}
            className={cn(
              'relative size-5 rounded-full border transition-colors',
              cellDisabled ? 'cursor-not-allowed opacity-40' : 'cursor-pointer hover:border-bench-accent',
              checked ? 'border-bench-accent' : selected ? 'border-bench-ink/40' : 'border-bench-ink/15',
            )}
          >
            {checked && (
              <span className="absolute left-1/2 top-1/2 size-2.5 -translate-x-1/2 -translate-y-1/2 rounded-full bg-bench-accent" />
            )}
          </button>
        </div>
      );
    })}
  </div>
);

type AdditionalConfigProps = {
  open: boolean;
  onToggleOpen: () => void;
  name: string;
  onNameChange: (name: string) => void;
  namePlaceholder: string;
  difficulty: Level;
  onDifficultyChange: (level: Level) => void;
  theme: ThemeOption;
  onThemeChange: (theme: ThemeOption) => void;
  framework: FrameworkOption;
  onFrameworkChange: (framework: FrameworkOption) => void;
};

const AdditionalConfig = ({
  open,
  onToggleOpen,
  name,
  onNameChange,
  namePlaceholder,
  difficulty,
  onDifficultyChange,
  theme,
  onThemeChange,
  framework,
  onFrameworkChange,
}: AdditionalConfigProps) => (
  <CollapsibleCard title="Additional Configuration" open={open} onToggleOpen={onToggleOpen}>
    <Text variant="body" className="max-w-2xl pl-7 text-[14px] leading-relaxed text-bench-ink-muted">
      Name the lab, set its difficulty, the app it simulates, and the stack it's built on. These feed straight into the
      generated spec.
    </Text>
    <div className="mt-5 flex flex-col">
      <div className="flex flex-col gap-2 border-b border-bench-rule/40 py-3 pl-3 pr-1">
        <div className="flex min-w-0 flex-col gap-0.5">
          <Text variant="body" className="text-[14px] text-bench-ink-soft">
            Lab name
          </Text>
          <Text variant="body" className="text-[12px] leading-relaxed text-bench-ink-muted">
            Optional — defaults to a summary of your picks.
          </Text>
        </div>
        <Input
          value={name}
          onChange={event => onNameChange(event.target.value)}
          placeholder={namePlaceholder}
          maxLength={200}
          aria-label="Lab name"
        />
      </div>
      <ConfigRow label="Difficulty" hint="Sets the level of every selected vulnerability.">
        <SelectChip
          value={difficulty}
          onChange={onDifficultyChange}
          options={DIFFICULTY_OPTIONS}
          format={level => DIFFICULTY_LABELS[level]}
          ariaLabel="Difficulty"
        />
      </ConfigRow>
      <ConfigRow label="Theme" hint="The product the lab simulates.">
        <SelectChip value={theme} onChange={onThemeChange} options={THEME_OPTIONS} ariaLabel="Theme" />
      </ConfigRow>
      <ConfigRow label="Tech stack" hint="Backend framework — the frontend is paired automatically.">
        <SelectChip
          value={framework}
          onChange={onFrameworkChange}
          options={FRAMEWORK_OPTIONS}
          format={value => FRAMEWORK_LABELS[value]}
          ariaLabel="Tech stack"
        />
      </ConfigRow>
    </div>
  </CollapsibleCard>
);

type ConfigRowProps = { label: string; hint: string; children: ReactNode };

const ConfigRow = ({ label, hint, children }: ConfigRowProps) => (
  <div className="flex items-center justify-between gap-4 border-b border-bench-rule/40 py-3 pl-3 pr-1 last:border-b-0">
    <div className="flex min-w-0 flex-col gap-0.5">
      <Text variant="body" className="text-[14px] text-bench-ink-soft">
        {label}
      </Text>
      <Text variant="body" className="text-[12px] leading-relaxed text-bench-ink-muted">
        {hint}
      </Text>
    </div>
    {children}
  </div>
);
