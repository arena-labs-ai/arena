import type { Lab } from '@arena/api/contract';
import { Link } from 'react-router-dom';
import { frameworkLabel, labLevel } from './lab-display.js';
import { LabStatusBadge } from '../../../components/bench/badge.js';
import { BenchCard } from '../../../components/bench/card.js';
import { CtaButton } from '../../../components/bench/cta-button.js';
import { CoverageRadar } from '../../../components/bench/radar-coverage.js';
import { Text } from '../../../components/bench/text.js';
import { decorativeRadar } from '../../../lib/capabilities.js';

// Deterministic radar per lab so the same lab always renders the same chart.
const radarFor = decorativeRadar;

// MOCK: labs have no description/summary field yet (see Linear "lab description").
const MOCK_DESCRIPTION = 'Exploit a misconfigured monitoring system that has blind spots in its security coverage.';

export const LabPreviewCard = ({ lab }: { lab: Lab }) => {
  const level = labLevel(lab);
  const tags = [frameworkLabel(lab), lab.config.techStack.database];

  return (
    <BenchCard className="flex h-full flex-col gap-8 rounded-[4px] border-bench-border p-5">
      <div className="relative flex flex-col gap-3 pr-20">
        <div className="absolute right-0 top-0">
          <CoverageRadar values={radarFor(lab.id)} size={80} />
        </div>
        <div className="flex items-center gap-2">
          <Text variant="cardTitle">{lab.name}</Text>
          <LabStatusBadge status={lab.status} live={lab.live} />
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="rounded-[11px] bg-bench-badge/10 px-2 py-0.5">
            <Text variant="cardBadge" className="text-bench-badge">
              {level}
            </Text>
          </span>
          <Text variant="cardTag" className="text-bench-ink/60">
            {tags.join(' / ')}
          </Text>
        </div>
        <Text variant="body" className="max-w-[315px] text-[12px] leading-[18px] text-bench-ink/60">
          {MOCK_DESCRIPTION}
        </Text>
      </div>
      <div className="mt-auto flex w-full justify-end">
        <CtaButton
          variant="solidDark"
          className="w-1/2 justify-center rounded-[7px] px-3 py-2.5 text-[12px] font-medium"
          asChild
        >
          <Link to={`/labs/${lab.id}`}>View Lab</Link>
        </CtaButton>
      </div>
    </BenchCard>
  );
};
