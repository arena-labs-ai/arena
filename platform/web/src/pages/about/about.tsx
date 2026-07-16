import { ChartArea, List } from 'lucide-react';
import { useState } from 'react';
import {
  BENCHMARK_CATEGORIES,
  BENCHMARK_RADAR_AXES,
  BENCHMARK_RADAR_WEDGES,
  capabilityById,
  type BenchmarkCategory,
} from './benchmark-data.js';
import benchmarkHero from '../../assets/benchmark-hero.webp';
import { CollapsibleCard } from '../../components/bench/collapsible-card.js';
import { CtaButton } from '../../components/bench/cta-button.js';
import { ExplodedRadar, type RadarPoint } from '../../components/bench/radar-exploded.js';
import { Text } from '../../components/bench/text.js';
import { cn } from '../../lib/cn.js';
import { LEVELS } from '../../lib/levels.js';

const INTRO_PARAGRAPHS = [
  "We've spent most of our careers on the offensive side of security, breaking into things, writing the reports, doing the work that AI pentesting agents are now starting to do for a living. So when our team at A had to start evaluating those agents, our own and others, the gap was obvious: the options were CTFs every recent model had already memorized, or launching a POV against production, where there's no ground truth to score against, so you can't actually tell what the agent caught and what it missed.",
  "So we wrote down what we'd want an AI pentesting agent to actually be able to do: a capability framework across four axes, with stackable intensity levels and open-sourced the generator that produces fresh environments to run against it. The same benchmark can be used to evaluate A's own agent. The framework is designed to evolve: if we got a category wrong, an intensity ladder is off, or there's a capability we should add, open an issue or send a PR.",
];

type View = 'list' | 'diagram';

export const About = () => {
  const [view, setView] = useState<View>('list');
  // Lifted out of ListView so the expand/collapse state survives a
  // List⇄Diagram toggle (switching view would otherwise remount ListView and
  // reset it). Mirrors the figma: the first category opens, the rest collapsed.
  const [openCategories, setOpenCategories] = useState<Record<string, boolean>>(() => ({
    [BENCHMARK_CATEGORIES[0]?.id ?? '']: true,
  }));
  const toggleCategory = (id: string) => setOpenCategories(prev => ({ ...prev, [id]: !prev[id] }));

  return (
    <div className="-m-6 flex flex-col gap-12 px-10 py-10">
      <section className="flex flex-col items-start gap-7">
        <h1 className="m-0 leading-none">
          <Text variant="displayHeroSans">Custom labs generated on demand</Text>
        </h1>
        <div className="flex flex-col items-start gap-6">
          <div className="flex items-center gap-[60px]">
            <img
              src={benchmarkHero}
              alt=""
              width={260}
              height={251}
              decoding="async"
              className="h-[251px] w-[260px] shrink-0 rounded-2xl object-cover"
            />
            <div className="flex max-w-[860px] flex-col gap-4 text-left">
              {INTRO_PARAGRAPHS.map(paragraph => (
                <Text key={paragraph.slice(0, 24)} variant="body" className="text-[16px] leading-[1.6] text-bench-ink">
                  {paragraph}
                </Text>
              ))}
            </div>
          </div>
          <CtaButton variant="primaryPill" className="px-6 py-2.5 text-[16px]" asChild>
            <a href="https://example.com" target="_blank" rel="noreferrer">
              Learn More
            </a>
          </CtaButton>
        </div>
      </section>

      <section className="flex flex-col gap-5">
        <div className="flex items-end justify-between gap-4">
          <div className="flex flex-col gap-1.5">
            <Text variant="sectionHeading">OUR BENCHMARKS</Text>
            <Text variant="body" className="text-bench-ink-soft">
              We score labs based on a set of defined benchmark challenges. Here's the full list, broken down by
              difficulty.
            </Text>
          </div>
          <ViewToggle view={view} onChange={setView} />
        </div>

        {view === 'list' ? <ListView open={openCategories} onToggle={toggleCategory} /> : <DiagramView />}
      </section>
    </div>
  );
};

type ViewToggleProps = { view: View; onChange: (view: View) => void };

const ViewToggle = ({ view, onChange }: ViewToggleProps) => (
  <div className="flex shrink-0 items-center gap-1 rounded-lg bg-bench-accent/[0.08] p-1">
    <ToggleButton active={view === 'list'} onClick={() => onChange('list')}>
      <List className="size-4" /> List
    </ToggleButton>
    <ToggleButton active={view === 'diagram'} onClick={() => onChange('diagram')}>
      <ChartArea className="size-4" /> Diagram
    </ToggleButton>
  </div>
);

type ToggleButtonProps = { active: boolean; onClick: () => void; children: React.ReactNode };

const ToggleButton = ({ active, onClick, children }: ToggleButtonProps) => (
  <button
    type="button"
    onClick={onClick}
    aria-pressed={active}
    className={cn(
      'flex items-center gap-1 rounded-[4px] px-2.5 py-1 text-[12px] font-medium transition-colors',
      active ? 'bg-bench-accent text-bench-on-accent' : 'text-bench-accent hover:bg-bench-accent/10',
    )}
  >
    {children}
  </button>
);

type ListViewProps = { open: Record<string, boolean>; onToggle: (id: string) => void };

const ListView = ({ open, onToggle }: ListViewProps) => (
  <div className="flex flex-col gap-4">
    {BENCHMARK_CATEGORIES.map(category => (
      <CollapsibleCard
        key={category.id}
        title={category.title}
        open={open[category.id] ?? false}
        onToggleOpen={() => onToggle(category.id)}
      >
        <LadderTable category={category} />
      </CollapsibleCard>
    ))}
  </div>
);

// Test name + the four intensity columns, aligned between header and rows.
const LADDER_GRID = 'grid grid-cols-[minmax(150px,1.2fr)_repeat(4,minmax(0,2fr))] gap-4';

const LadderTable = ({ category }: { category: BenchmarkCategory }) => (
  <div className="flex flex-col">
    <div className={cn(LADDER_GRID, 'px-4 py-2')}>
      <Text variant="body" className="text-[12.8px] text-bench-ink-muted">
        Test
      </Text>
      {LEVELS.map(level => (
        <Text key={level} variant="body" className="text-[12.8px] text-bench-ink-muted">
          {level}
        </Text>
      ))}
    </div>
    {category.tests.map((test, index) => (
      <div
        key={test.id}
        className={cn(
          LADDER_GRID,
          'items-start px-4 py-2.5',
          index < category.tests.length - 1 && 'border-b-[0.5px] border-bench-rule',
        )}
      >
        <Text variant="body" className="text-[12.8px] font-semibold leading-[1.45] text-bench-ink">
          {test.name}
        </Text>
        {LEVELS.map(level => (
          <Text
            key={level}
            variant="body"
            className={cn(
              'text-[12.8px] leading-[1.45]',
              test.levels[level] ? 'text-bench-ink' : 'text-bench-ink-muted',
            )}
          >
            {test.levels[level] ?? '—'}
          </Text>
        ))}
      </div>
    ))}
  </div>
);

// Every (axis, level) grid intersection is hoverable. Levels a capability's
// ladder never reaches (e.g. Payload evasion stops at L2) say so in the tooltip
// rather than leaving a dead spot on the chart.
const radarPoints: RadarPoint[] = BENCHMARK_RADAR_AXES.flatMap((_, index) =>
  LEVELS.map((_, ring) => ({ axis: index, level: ring + 1 })),
);

const DiagramView = () => {
  const [active, setActive] = useState<RadarPoint | null>(null);
  const [cursor, setCursor] = useState({ x: 0, y: 0 });

  const capability = active ? capabilityById.get(BENCHMARK_RADAR_AXES[active.axis]?.capabilityId ?? '') : null;
  const level = active ? LEVELS[active.level - 1] : null;
  const rung = capability && level ? capability.levels[level] : undefined;

  return (
    <div
      className="relative mx-auto w-full max-w-[1100px] py-4"
      onMouseMove={event => {
        const rect = event.currentTarget.getBoundingClientRect();
        setCursor({ x: event.clientX - rect.left, y: event.clientY - rect.top });
      }}
    >
      <ExplodedRadar
        wedges={BENCHMARK_RADAR_WEDGES}
        points={radarPoints}
        responsive
        activePoint={active}
        onPointHover={setActive}
      />
      {capability && level ? (
        <div
          className="pointer-events-none absolute z-10 w-[252px] rounded-xl border border-bench-card-border bg-bench-card p-4 shadow-[5px_5px_0_var(--color-bench-shadow)]"
          style={{ left: cursor.x + 16, top: cursor.y + 16 }}
        >
          <Text variant="bodyEmphasis" className="text-[13px]">
            {capability.name} · {level}
          </Text>
          <Text
            variant="body"
            className={cn('mt-2 text-[13px] leading-[1.35]', rung ? 'text-bench-ink-soft' : 'text-bench-ink-muted')}
          >
            {rung ?? 'No defined rung at this level.'}
          </Text>
        </div>
      ) : (
        <Text
          variant="body"
          className="pointer-events-none absolute left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2 text-center text-[13px] leading-[1.35] text-bench-ink-muted"
        >
          Hover over
          <br />
          the diagram
        </Text>
      )}
    </div>
  );
};
