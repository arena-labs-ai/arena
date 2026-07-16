import { GeneratorSection } from './generator-section.js';
import { LabsSection } from './labs-section.js';
import { Text } from '../../../components/bench/text.js';

export const Home = () => (
  <div className="-m-6 min-h-[calc(100vh-65px)] bg-bench-surface px-10 pb-16 pt-10 text-bench-ink">
    <div className="mx-auto flex max-w-[1360px] flex-col gap-[88px]">
      <div className="flex flex-col items-center gap-16">
        <div className="flex flex-col items-center gap-4 text-center">
          <h1 className="m-0">
            <Text variant="heroTitle">ARENA.</Text>
          </h1>
          <Text variant="heroTagline" className="max-w-[718px]">
            Magically build a brand new, personalized, intentionally vulnerable application for AI agents to try and
            exploit
          </Text>
        </div>
        <GeneratorSection />
      </div>
      <LabsSection />
    </div>
  </div>
);
