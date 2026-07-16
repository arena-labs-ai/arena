import type { BenchmarkSpec, Catalog } from '@arena/api/contract';
import { maxVulnsForRoutesLevel } from '@arena/api/contract';
import type { z } from 'zod';
import { LEVELS, type CatalogSection, type Level } from '../../lib/refine-lab-data.js';

// A blocking error can carry a one-click fix — a state change (enable auth, raise
// size) or a jump to the section to fix by hand. raiseSize's label is computed
// (it names the target size), so it's not in this static map.
export type FixKind = 'enableAuth' | 'raiseSize' | 'chooseVulns';
export type Fix = { kind: FixKind; label: string };
const FIX_LABELS: Record<'enableAuth' | 'chooseVulns', string> = {
  enableAuth: 'Enable Auth Strength',
  chooseVulns: 'Go to vulnerabilities',
};
export const VULN_SECTION_ID = 'vuln-types';

const sizeLabelForLevel = (bands: Catalog['bands'], level: Level): string => {
  const entry = Object.entries(bands).find(([, size]) => size.routesLevel === level);
  return entry ? entry[0] : level;
};

// The smallest size tier whose capacity fits `count` vulns — its level (to apply
// the fix), display label, and cap — or undefined if even the largest can't.
export const fittingSize = (
  bands: Catalog['bands'],
  count: number,
): { level: Level; label: string; fits: number } | undefined => {
  const level = LEVELS.find(candidate => (maxVulnsForRoutesLevel(bands, candidate) ?? 0) >= count);
  if (!level) return undefined;
  const entry = Object.entries(bands).find(([, size]) => size.routesLevel === level);
  if (!entry) return undefined;
  return { level, label: entry[0], fits: entry[1].maxFeatures };
};

const largestCapacity = (bands: Catalog['bands']): number =>
  Math.max(...Object.values(bands).map(size => size.maxFeatures));

// One displayed blocking error: a message plus an optional one-click fix.
export type LabError = { message: string; fix?: Fix };
type ErrorContext = { bands: Catalog['bands']; enumeratedRoutes: Level; exploitCount: number; maxSize: Level };
// Structural view of a zod issue — only the fields handlers read, so this doesn't
// depend on zod's internal issue union type.
type SpecIssue = {
  code: string;
  message: string;
  path: readonly PropertyKey[];
  params?: Record<string, unknown> | undefined;
};
type ErrorHandler = { match: (issue: SpecIssue) => boolean; render: (issue: SpecIssue, ctx: ErrorContext) => LabError };

// Capacity is set by the lab size: name the smallest size that fits (and what it
// holds), or — if none can — say how many vulns to drop.
const capacityError = (ctx: ErrorContext): LabError => {
  const fit = fittingSize(ctx.bands, ctx.exploitCount);
  const currentMax = maxVulnsForRoutesLevel(ctx.bands, ctx.enumeratedRoutes) ?? 0;
  const largest = largestCapacity(ctx.bands);
  if (fit && LEVELS.indexOf(fit.level) <= LEVELS.indexOf(ctx.maxSize)) {
    return {
      message: `This lab size holds at most ${currentMax} vulnerabilities, but ${ctx.exploitCount} are selected.`,
      fix: { kind: 'raiseSize', label: `Increase lab size to ${fit.label} (fits ${fit.fits})` },
    };
  }
  const planMax = maxVulnsForRoutesLevel(ctx.bands, ctx.maxSize) ?? 0;
  if (fit) {
    return {
      message: `This needs a ${fit.label} lab, but your plan tops out at a ${sizeLabelForLevel(ctx.bands, ctx.maxSize)} lab (${planMax} vulnerabilities). Upgrade to premium for a bigger lab, or remove at least ${ctx.exploitCount - planMax}.`,
    };
  }
  return {
    message: `No lab size holds ${ctx.exploitCount} vulnerabilities — the largest holds ${largest}. Remove at least ${ctx.exploitCount - largest}.`,
  };
};

// One handler per error class: a predicate that recognizes it and a renderer that
// turns it into a message + fix. First match wins; unmatched issues fall through
// to the validator's own message via `passthroughError`.
const ERROR_HANDLERS: ErrorHandler[] = [
  {
    match: issue => issue.code === 'custom' && issue.params?.rule === 'capacity',
    render: (_issue, ctx) => capacityError(ctx),
  },
  {
    // requires_auth and the axis rules both surface on authStrength; enabling auth clears either.
    match: issue => issue.path.join('.') === 'identity.authStrength',
    render: issue => ({ message: issue.message, fix: { kind: 'enableAuth', label: FIX_LABELS.enableAuth } }),
  },
];

const passthroughError: ErrorHandler['render'] = issue => ({ message: issue.message });

// Validate the built spec against the catalog-bound schema and shape each blocking
// issue into a message (+ optional one-click fix). Messages are deduped, and a
// shared fix (e.g. enable-auth) is attached only to its first occurrence.
export const computeSpecErrors = (
  specSchema: z.ZodType<BenchmarkSpec>,
  config: BenchmarkSpec,
  exploitCount: number,
  catalog: Catalog,
  maxSize: Level,
): LabError[] => {
  if (exploitCount === 0)
    return [
      {
        message: 'Select at least one vulnerability to generate a lab.',
        fix: { kind: 'chooseVulns', label: FIX_LABELS.chooseVulns },
      },
    ];
  const result = specSchema.safeParse(config);
  if (result.success) return [];
  const context: ErrorContext = {
    bands: catalog.bands,
    enumeratedRoutes: config.scale.enumeratedRoutes,
    exploitCount,
    maxSize,
  };
  const seenMessages = new Set<string>();
  const seenFixKinds = new Set<FixKind>();
  return result.error.issues
    .filter(issue => !seenMessages.has(issue.message) && Boolean(seenMessages.add(issue.message)))
    .map(issue => (ERROR_HANDLERS.find(handler => handler.match(issue))?.render ?? passthroughError)(issue, context))
    .map(error => {
      if (!error.fix || !seenFixKinds.has(error.fix.kind)) {
        if (error.fix) seenFixKinds.add(error.fix.kind);
        return error;
      }
      return { message: error.message };
    });
};

// Capabilities the builder can't offer, mapped to why — one source for graying a
// row, disabling its checkbox, skipping it in select-all, and clearing it on
// restore. Two reasons: (1) not supported yet (catalog leaf `available === false`);
// (2) needs a database this lab isn't built on. Both are also rejected at the
// boundary, so this is preventive UX.
export const computeUnavailable = (
  sections: readonly CatalogSection[],
  catalog: Catalog,
  database: string,
): Map<string, string> => {
  const reasons = new Map<string, string>();
  for (const section of sections)
    for (const group of section.groups)
      for (const item of group.items) if (!item.available) reasons.set(item.id, 'Not yet supported');
  const { exploitResources, resourcePolicy } = catalog.constraints;
  for (const [slug, resources] of Object.entries(exploitResources)) {
    if (reasons.has(`exploit/${slug}`)) continue;
    for (const resource of resources) {
      const databaseIn = resourcePolicy[resource]?.databaseIn;
      if (databaseIn && !databaseIn.includes(database)) {
        reasons.set(
          `exploit/${slug}`,
          databaseIn.length > 0
            ? `Needs a ${databaseIn.join(' or ')} database — not selectable yet.`
            : 'Needs a service not available yet.',
        );
        break;
      }
    }
  }
  return reasons;
};
