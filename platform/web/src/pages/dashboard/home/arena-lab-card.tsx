import type { Lab } from '@arena/api/contract';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { ArrowRight } from 'lucide-react';
import { Link, useNavigate } from 'react-router-dom';
import { toast } from 'sonner';
import { frameworkLabel, labLevel } from './lab-display.js';
import { LabStatusBadge } from '../../../components/bench/badge.js';
import { BenchCard } from '../../../components/bench/card.js';
import { CtaButton } from '../../../components/bench/cta-button.js';
import { CoverageRadar, radarValuesFromSeed } from '../../../components/bench/radar-coverage.js';
import { Text } from '../../../components/bench/text.js';
import { api } from '../../../lib/api.js';

const footerClass = 'w-full justify-center rounded-[7px] px-3 py-2.5 text-[12px] font-medium';

// A curated ARENA lab. Once the user has a clone, the card switches to that
// copy's status + a "View lab" link instead of "Use lab".
export const ArenaLabCard = ({ lab, clone }: { lab: Lab; clone: Lab | null }) => {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const tags = [frameworkLabel(lab), lab.config.techStack.database];

  const useLab = useMutation({
    mutationFn: () => api.arenaLabsUse(lab.id),
    onSuccess: created => {
      void queryClient.invalidateQueries({ queryKey: ['labs'] });
      void queryClient.invalidateQueries({ queryKey: ['arenaLabs'] });
      toast.success(`Added “${created.name}” to your labs`);
      void navigate(`/labs/${created.id}`);
    },
    onError: (error: Error) => toast.error(`Couldn't use lab: ${error.message}`),
  });

  return (
    <BenchCard className="flex h-full min-h-[230px] flex-col gap-8 rounded-[4px] border-bench-border p-6 transition-shadow duration-200 hover:shadow-md">
      <div className="relative flex flex-col gap-4 pr-20">
        <div className="absolute right-0 top-0">
          <CoverageRadar values={radarValuesFromSeed(lab.id)} size={80} />
        </div>
        <div className="flex items-center gap-2">
          <Text variant="cardTitle">{lab.name}</Text>
          {clone && <LabStatusBadge status={clone.status} live={clone.live} />}
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="rounded-[11px] bg-bench-badge/10 px-2 py-0.5">
            <Text variant="cardBadge" className="text-bench-badge">
              {labLevel(lab)}
            </Text>
          </span>
          <Text variant="cardTag" className="text-bench-ink/60">
            {tags.join(' / ')}
          </Text>
        </div>
      </div>

      <div className="mt-auto">
        {clone ? (
          <CtaButton variant="solidDark" className={footerClass} asChild>
            <Link to={`/labs/${clone.id}`}>
              View lab
              <ArrowRight className="size-3.5" />
            </Link>
          </CtaButton>
        ) : (
          <CtaButton
            variant="solidDark"
            className={footerClass}
            disabled={useLab.isPending}
            onClick={() => useLab.mutate()}
          >
            {useLab.isPending ? 'Adding…' : 'Use lab'}
          </CtaButton>
        )}
      </div>
    </BenchCard>
  );
};
