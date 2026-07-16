import { type BenchmarkSpec, type Catalog, specSchemaForCatalog, specWarnings } from '@arena/api/contract';
import { type Dispatch, type SetStateAction, useEffect, useMemo } from 'react';
import { computeSpecErrors, computeUnavailable, type LabError } from './refine-lab-errors.js';
import type { CatalogSection, Level, Selection } from '../../lib/refine-lab-data.js';

// Live "what goes with what" feedback: validate the built spec against the same
// catalog-bound schema the API enforces so the user can't submit a spec the
// spawner would reject. Errors block generation; warnings are advisory. Also
// clears any restored-but-now-unavailable pick so a disabled row can't strand it.
export const useSpecValidation = (
  catalog: Catalog,
  config: BenchmarkSpec,
  exploitCount: number,
  sections: readonly CatalogSection[],
  setSelection: Dispatch<SetStateAction<Selection>>,
  maxSize: Level,
): { errors: LabError[]; warnings: readonly string[]; unavailable: ReadonlyMap<string, string> } => {
  const specSchema = useMemo(() => specSchemaForCatalog(catalog), [catalog]);
  const errors = useMemo(
    () => computeSpecErrors(specSchema, config, exploitCount, catalog, maxSize),
    [specSchema, config, exploitCount, catalog, maxSize],
  );
  const warnings = useMemo(
    () => (exploitCount === 0 ? [] : specWarnings(catalog, config)),
    [catalog, config, exploitCount],
  );
  const unavailable = useMemo(
    () => computeUnavailable(sections, catalog, config.techStack.database),
    [catalog, config.techStack.database, sections],
  );

  useEffect(() => {
    setSelection(prev => {
      const stuck = [...unavailable.keys()].filter(id => prev[id]?.selected);
      if (stuck.length === 0) return prev;
      const next = { ...prev };
      for (const id of stuck) {
        const current = next[id];
        if (current) next[id] = { ...current, selected: false };
      }
      return next;
    });
  }, [unavailable, setSelection]);

  return { errors, warnings, unavailable };
};
