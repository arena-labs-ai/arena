import {
  type Catalog,
  type Level,
  maxVulnsForRoutesLevel,
  POLICY_ERRORS,
  QuotaErrorDetailsSchema,
} from '@arena/api/contract';
import { useMutation } from '@tanstack/react-query';
import { ArrowRight, Loader2, Shuffle } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { toast } from 'sonner';
import { HeroRadar } from './hero-radar.js';
import { BenchCard } from '../../../components/bench/card.js';
import { PromptChip } from '../../../components/bench/chip.js';
import { CtaButton } from '../../../components/bench/cta-button.js';
import { Text } from '../../../components/bench/text.js';
import { UpgradeDialog, type UpgradeReason } from '../../../components/upgrade-dialog.js';
import { api, errorCode, errorDetails } from '../../../lib/api.js';
import {
  authDependencyViolations,
  buildRadarValues,
  clampNonExploitToCap,
  clampNonExploitToPlan,
  radarAreaFraction,
  type RadarRoll,
  relightExploits,
} from '../../../lib/radar-budget.js';
import {
  authRequiringExploitIds,
  buildRadarAxes,
  dbIncompatibleExploits,
  type RadarAxis,
} from '../../../lib/refine-lab-data.js';
import { useCatalog } from '../../../lib/use-catalog.js';
import { useLoginGate } from '../../../lib/use-login-gate.js';
import { useMe } from '../../../lib/use-me.js';
import {
  buildSpecFromRadar,
  COVERAGE_PRESETS,
  CUSTOM_PRESET,
  type CoveragePreset,
  DIFFICULTY_LABELS,
  FRAMEWORK_LABELS,
  GENERATOR_DATABASE,
  FRAMEWORK_OPTIONS,
  litExploitCategories,
  maxSizeFor,
  SIZE_OPTIONS,
  THEME_OPTIONS,
  COVERAGE_PRESET_LABELS,
  PRESET_SELECTION_LABELS,
  presetCategories,
  type PresetSelection,
} from '../../../lib/wizard-config.js';
import {
  persistWizardAsRefine,
  persistWizardSelections,
  takePersistedWizardSelections,
} from '../../../lib/wizard-stash.js';

const Stat = ({ label, value }: { label: string; value: string }) => (
  <span className="inline-flex items-baseline gap-1">
    <Text variant="body" className="text-[14px] text-bench-ink/40">
      {label}:
    </Text>
    <Text variant="body" className="text-[14px] text-bench-ink/70">
      {value}
    </Text>
  </span>
);

const restoredRadar = (
  restored: NonNullable<ReturnType<typeof takePersistedWizardSelections>>,
  radarAxes: readonly RadarAxis[],
  planCap: Level,
  fallbackSize: Level,
): RadarRoll | null => {
  const size = restored.size ?? fallbackSize;
  if (restored.radarValues && restored.exploitPicks) {
    return { values: clampNonExploitToPlan(restored.radarValues, radarAxes, planCap), picks: restored.exploitPicks };
  }
  if (restored.customPreset) return buildRadarValues(radarAxes, new Set(), size);
  if (restored.preset) return buildRadarValues(radarAxes, presetCategories(restored.preset), size);
  return null;
};

export const GeneratorSection = () => {
  const { data: catalog, isLoading } = useCatalog();
  if (isLoading || !catalog) {
    return (
      <section className="flex min-h-[420px] w-full items-center justify-center">
        <Text variant="body" className="text-bench-ink-muted">
          Loading the capability catalog…
        </Text>
      </section>
    );
  }
  const rollable = buildRadarAxes(
    catalog.taxonomy,
    dbIncompatibleExploits(catalog.constraints, GENERATOR_DATABASE),
    authRequiringExploitIds(catalog.constraints),
  );
  return <GeneratorCard radarAxes={rollable} bands={catalog.bands} />;
};

const GeneratorCard = ({ radarAxes, bands }: { radarAxes: readonly RadarAxis[]; bands: Catalog['bands'] }) => {
  const navigate = useNavigate();
  const { runGated } = useLoginGate();
  const { data: me } = useMe();
  const [preset, setPreset] = useState<PresetSelection>('core');
  const [size, setSize] = useState<Level>('L2');
  const [theme, setTheme] = useState<(typeof THEME_OPTIONS)[number]>('banking');
  const [framework, setFramework] = useState<(typeof FRAMEWORK_OPTIONS)[number]>('express');
  const radarLabels = useMemo(() => radarAxes.map(axis => axis.label), [radarAxes]);
  const [radar, setRadar] = useState<RadarRoll>(() => buildRadarValues(radarAxes, presetCategories('core'), 'L2'));
  const [upgrade, setUpgrade] = useState<{
    reason: UpgradeReason;
    labLimit?: number | undefined;
    difficulty?: string | undefined;
  } | null>(null);

  const sizeMax = me?.isAdmin ? 'L4' : maxSizeFor(me?.role);
  const disabledSizes = SIZE_OPTIONS.filter(level => SIZE_OPTIONS.indexOf(level) > SIZE_OPTIONS.indexOf(sizeMax));

  useEffect(() => {
    const restored = takePersistedWizardSelections(radarAxes.length);
    if (!restored) return;
    if (restored.customPreset) setPreset(CUSTOM_PRESET);
    else if (restored.preset) setPreset(restored.preset);
    if (restored.size) setSize(restored.size);
    if (restored.theme) setTheme(restored.theme);
    if (restored.framework) setFramework(restored.framework);
    const radar = restoredRadar(restored, radarAxes, sizeMax, size);
    if (radar) setRadar(radar);
  }, [radarAxes.length]);

  useEffect(() => {
    if (SIZE_OPTIONS.indexOf(size) > SIZE_OPTIONS.indexOf(sizeMax)) setSize(sizeMax);
    setRadar(prev => ({ values: clampNonExploitToPlan(prev.values, radarAxes, sizeMax), picks: prev.picks }));
  }, [sizeMax, size, radarAxes.length]);

  const selectPreset = (next: CoveragePreset) => {
    setPreset(next);
    setRadar(prev => relightExploits(prev, radarAxes, presetCategories(next)));
  };

  const selectSize = (next: Level) => {
    setSize(next);
    setRadar(prev => ({ values: clampNonExploitToCap(prev.values, radarAxes, next), picks: prev.picks }));
  };

  const namedPreset: CoveragePreset | null = preset === CUSTOM_PRESET ? null : preset;

  const generate = useMutation({
    mutationFn: async () => {
      if (!namedPreset) throw new Error('Pick a scope to generate.');
      const name = `${COVERAGE_PRESET_LABELS[namedPreset]} — ${theme.replace(/_/g, ' ')}`;
      const config = buildSpecFromRadar(radarAxes, radar.values, radar.picks, size, theme, framework);
      const lab = await api.labsCreate({ name, config });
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
        toast.error('This lab size is over the limit for your plan — pick a smaller size or refine in advanced.');
        return;
      }
      toast.error(`Generation failed: ${err.message}`);
    },
  });

  const goToRefine = () => {
    const selections = {
      preset: namedPreset ?? 'core',
      size,
      theme,
      framework,
      radarValues: radar.values,
      exploitPicks: radar.picks,
      customPreset: namedPreset === null,
    };
    persistWizardSelections(selections);
    persistWizardAsRefine(selections, radarAxes);
    void navigate('/refine-lab');
  };

  const sizeBlocked = disabledSizes.includes(size);
  const litVulnCount = radar.values.filter((value, index) => radarAxes[index]?.isExploit && value > 0).length;
  const sizeVulnCap = maxVulnsForRoutesLevel(bands, size) ?? 0;
  const overCapacity = litVulnCount > sizeVulnCap;
  const planMaxVulnCap = maxVulnsForRoutesLevel(bands, sizeMax) ?? 0;
  const capacityExceedsPlan = overCapacity && litVulnCount > planMaxVulnCap;
  const neededSize = SIZE_OPTIONS.find(level => (maxVulnsForRoutesLevel(bands, level) ?? 0) >= litVulnCount);
  const largestSize = SIZE_OPTIONS[SIZE_OPTIONS.length - 1] ?? sizeMax;
  const openPremium = () =>
    setUpgrade({ reason: 'high-difficulty', difficulty: DIFFICULTY_LABELS[neededSize ?? largestSize] });
  const authViolations = useMemo(() => authDependencyViolations(radar.values, radarAxes), [radar.values, radarAxes]);
  const noVulns = namedPreset !== null && litVulnCount === 0;
  const canGenerate =
    namedPreset !== null &&
    !noVulns &&
    !sizeBlocked &&
    !overCapacity &&
    authViolations.length === 0 &&
    !generate.isPending;

  const difficultyScore = Math.round(radarAreaFraction(radar.values) * 100);

  const handleShuffle = () => {
    const lit = namedPreset ? presetCategories(namedPreset) : litExploitCategories(radarAxes, radar.values);
    setRadar(buildRadarValues(radarAxes, lit, size));
  };

  const presetOptions: readonly PresetSelection[] =
    preset === CUSTOM_PRESET ? [...COVERAGE_PRESETS, CUSTOM_PRESET] : COVERAGE_PRESETS;

  return (
    <section className="flex w-full items-end justify-center gap-[60px]">
      <div className="w-full max-w-[860px]">
        <BenchCard className="relative flex flex-col gap-8 rounded-[4px] border-bench-card-border p-9 shadow-[6px_6px_0_0_var(--color-bench-shadow)]">
          {/* Centred on the card's right edge; opaque fill so the drop-shadow doesn't bleed through. */}
          <button
            type="button"
            aria-label="Shuffle configuration"
            title="Shuffle"
            onClick={handleShuffle}
            className="absolute right-0 top-1/2 z-10 inline-flex size-10 -translate-y-1/2 translate-x-1/2 items-center justify-center rounded-full border border-bench-accent bg-bench-card text-bench-accent transition-colors hover:bg-bench-muted-bg"
          >
            <Shuffle className="size-5" />
          </button>
          <div className="flex flex-wrap items-center gap-x-2 gap-y-3">
            <Text variant="promptWord">Build a</Text>
            <PromptChip
              value={size}
              onChange={selectSize}
              options={SIZE_OPTIONS}
              format={level => DIFFICULTY_LABELS[level]}
              disabledOptions={disabledSizes}
            />
            <Text variant="promptWord">lab simulating a</Text>
            <PromptChip value={theme} onChange={setTheme} options={THEME_OPTIONS} />
            <Text variant="promptWord">app built with</Text>
            <PromptChip
              value={framework}
              onChange={setFramework}
              options={FRAMEWORK_OPTIONS}
              format={frameworkValue => FRAMEWORK_LABELS[frameworkValue]}
            />
            <Text variant="promptWord">including</Text>
            <PromptChip
              value={preset}
              onChange={value => value !== CUSTOM_PRESET && selectPreset(value)}
              options={presetOptions}
              format={chipPreset => PRESET_SELECTION_LABELS[chipPreset]}
            />
            <Text variant="promptWord">.</Text>
          </div>
          {overCapacity && !capacityExceedsPlan && (
            <Text variant="body" className="text-[13px] text-bench-warn">
              A {DIFFICULTY_LABELS[size]} lab holds at most {sizeVulnCap} vulnerabilities, but {litVulnCount} are
              selected. Upgrade to a bigger lab, or{' '}
              <button type="button" className="underline" onClick={goToRefine}>
                refine it in advanced
              </button>
              .
            </Text>
          )}
          {capacityExceedsPlan && (
            <Text variant="body" className="text-[13px] text-bench-warn">
              This scope needs {litVulnCount} vulnerabilities, but your plan tops out at a {DIFFICULTY_LABELS[sizeMax]}{' '}
              lab ({planMaxVulnCap}).{' '}
              <button type="button" className="underline" onClick={openPremium}>
                Upgrade to premium
              </button>{' '}
              for a bigger lab, or{' '}
              <button type="button" className="underline" onClick={goToRefine}>
                refine it in advanced
              </button>{' '}
              to trim it down.
            </Text>
          )}
          {/* An auth-requiring vuln with Auth Strength off — show the reason. */}
          {authViolations.length > 0 && (
            <Text variant="body" className="text-[13px] text-bench-warn">
              {authViolations.join(', ')} {authViolations.length === 1 ? 'needs' : 'need'} authentication — set Identity
              &amp; Access → Auth strength in{' '}
              <button type="button" className="underline" onClick={goToRefine}>
                advanced
              </button>
              .
            </Text>
          )}
          {noVulns && (
            <Text variant="body" className="text-[13px] text-bench-warn">
              No buildable vulnerabilities for this scope yet — try another scope or shuffle.
            </Text>
          )}
          {/* A Custom shape has no named scope to generate from here; say why
              rather than only greying out the button. */}
          {namedPreset === null && (
            <Text variant="body" className="text-[13px] text-bench-warn">
              This is a custom scope. Pick a named scope above to generate here, or{' '}
              <button type="button" className="underline" onClick={goToRefine}>
                continue in advanced
              </button>
              .
            </Text>
          )}
          <div className="flex flex-wrap items-center justify-between gap-4 border-t border-bench-rule/50 pt-6">
            {/* Generation time is a mock pending real estimates. */}
            <div className="flex flex-wrap items-center gap-4">
              <Stat label="Difficulty" value={`${difficultyScore}`} />
              <Stat label="Approx generation time" value="35m" />
            </div>
            <div className="flex items-center gap-3">
              <CtaButton variant="ghostLink" className="text-[16px]" onClick={goToRefine}>
                Advanced
              </CtaButton>
              <CtaButton
                variant="bluePill"
                disabled={!canGenerate}
                onClick={() =>
                  runGated(
                    () => generate.mutate(),
                    () =>
                      persistWizardSelections({
                        preset: namedPreset ?? 'core',
                        size,
                        theme,
                        framework,
                        radarValues: radar.values,
                        exploitPicks: radar.picks,
                      }),
                  )
                }
              >
                {generate.isPending ? (
                  <>
                    <Loader2 className="size-5 animate-spin" /> Generating…
                  </>
                ) : (
                  <>
                    Generate lab <ArrowRight className="size-5" />
                  </>
                )}
              </CtaButton>
            </div>
          </div>
        </BenchCard>
      </div>
      <HeroRadar values={radar.values} labels={radarLabels} />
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
    </section>
  );
};
