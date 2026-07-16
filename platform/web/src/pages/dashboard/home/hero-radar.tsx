import { useState } from 'react';
import { CoverageRadar } from '../../../components/bench/radar-coverage.js';

export const HeroRadar = ({ values, labels }: { values: number[]; labels: string[] }) => {
  const [activeAxis, setActiveAxis] = useState<number | null>(null);
  return (
    <div className="hidden shrink-0 self-start lg:block">
      <CoverageRadar values={values} labels={labels} size={394} activeAxis={activeAxis} onAxisHover={setActiveAxis} />
    </div>
  );
};
