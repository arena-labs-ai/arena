import type { SolutionScreenshot, SolutionSection } from '@arena/api/contract';
import { useState, type ComponentPropsWithoutRef } from 'react';
import Markdown, { type Components } from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { Chevron } from '../../components/bench/collapsible-card.js';
import { Text } from '../../components/bench/text.js';
import { cn } from '../../lib/cn.js';

// react-markdown renders structural HTML; we restyle each element to the bench
// design tokens so the writeup reads like the rest of the app rather than raw
// browser defaults. Fenced code lands in a dark `bench-code-bg` block (matching
// the lab-config viewer); inline code becomes a subtle chip.
const markdownComponents: Components = {
  p: ({ className, ...props }) => (
    <p className={cn('my-2 text-[15px] leading-relaxed text-bench-ink-soft', className)} {...props} />
  ),
  a: ({ className, ...props }) => (
    <a className={cn('text-bench-accent underline underline-offset-2', className)} {...props} />
  ),
  ul: ({ className, ...props }) => (
    <ul className={cn('my-2 list-disc space-y-1 pl-5 text-[15px] text-bench-ink-soft', className)} {...props} />
  ),
  ol: ({ className, ...props }) => (
    <ol className={cn('my-2 list-decimal space-y-1 pl-5 text-[15px] text-bench-ink-soft', className)} {...props} />
  ),
  strong: ({ className, ...props }) => <strong className={cn('font-semibold text-bench-ink', className)} {...props} />,
  h2: ({ className, ...props }) => (
    <h2 className={cn('mt-3 mb-1 text-[16px] font-semibold text-bench-ink', className)} {...props} />
  ),
  h3: ({ className, ...props }) => (
    <h3
      className={cn('mt-3 mb-1 text-[15px] font-semibold uppercase tracking-wide text-bench-ink', className)}
      {...props}
    />
  ),
  pre: ({ className, ...props }) => (
    <pre
      className={cn(
        'my-3 overflow-x-auto rounded-lg bg-bench-code-bg p-4 text-white',
        '[&_code]:bg-transparent [&_code]:p-0 [&_code]:text-white',
        className,
      )}
      {...props}
    />
  ),
  code: ({ className, children, ...props }: ComponentPropsWithoutRef<'code'>) => {
    const isBlock = /\blanguage-/.test(className ?? '');
    return (
      <code
        className={cn(
          'font-bench-mono text-[13px]',
          isBlock ? 'text-white' : 'rounded bg-bench-ink/10 px-1 py-0.5 text-bench-ink',
          className,
        )}
        {...props}
      >
        {children}
      </code>
    );
  },
};

const SolutionMarkdown = ({ body }: { body: string }) => (
  <Markdown components={markdownComponents} remarkPlugins={[remarkGfm]}>
    {body}
  </Markdown>
);

// Renders nothing if the image fails to load (e.g. demo-mode screenshots that
// aren't committed, or an S3 object that 404s) so the writeup never shows a
// broken-image icon and the text column reflows to full width.
const Screenshot = ({ url, feature }: { url: string; feature: string }) => {
  const [failed, setFailed] = useState(false);
  if (failed) return null;
  return (
    <div className="md:w-2/5 md:shrink-0">
      <img
        src={url}
        alt={`Screenshot of ${feature}`}
        loading="lazy"
        onError={() => setFailed(true)}
        className="w-full rounded-lg border border-bench-rule/40"
      />
    </div>
  );
};

export const SolutionAccordions = ({
  sections,
  screenshots,
}: {
  sections: SolutionSection[];
  screenshots: SolutionScreenshot[];
}) => {
  const [open, setOpen] = useState<Set<number>>(new Set());
  const screenshotByFeature = new Map(screenshots.map(s => [s.feature, s.url]));

  const toggle = (i: number) =>
    setOpen(prev => {
      const next = new Set(prev);
      if (next.has(i)) next.delete(i);
      else next.add(i);
      return next;
    });

  // A single unnamed section is the API's fallback for labs built before
  // structured sections existed (the whole solution.md) — render it as one
  // formatted block rather than a pointless single accordion.
  if (sections.length === 1 && sections[0] && sections[0].feature === '') {
    return (
      <div className="rounded-lg border border-bench-rule/40 px-4 py-3">
        <SolutionMarkdown body={sections[0].markdown} />
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-3">
      {sections.map((section, i) => {
        const isOpen = open.has(i);
        const shotUrl = screenshotByFeature.get(section.feature);
        return (
          <div key={`${section.feature}-${i}`} className="overflow-hidden rounded-lg border border-bench-rule/40">
            <button
              type="button"
              onClick={() => toggle(i)}
              className="flex w-full items-center gap-2 px-4 py-3 text-left hover:bg-bench-ink/[0.02]"
              aria-expanded={isOpen}
            >
              <Chevron open={isOpen} className="size-5" />
              <Text variant="bodyEmphasis" className="font-bench-mono text-[14px]">
                {section.feature}
              </Text>
            </button>
            {isOpen && (
              <div className="border-t border-bench-rule/30 px-4 pb-4 pt-3">
                <div className={cn('flex flex-col gap-4', shotUrl && 'md:flex-row md:items-start')}>
                  <div className="min-w-0 flex-1">
                    <SolutionMarkdown body={section.markdown} />
                  </div>
                  {shotUrl && <Screenshot url={shotUrl} feature={section.feature} />}
                </div>
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
};
