import type { Lab } from '@arena/api/contract';
import { useMemo, useState } from 'react';
import { labFramework, labLevel, labTheme, titleCase } from './lab-display.js';
import { DIFFICULTY_OPTIONS, FRAMEWORK_LABELS } from '../../../lib/wizard-config.js';

export type FilterOption = { value: string; label: string };

export type LabFilters = {
  levelOptions: FilterOption[];
  themeOptions: FilterOption[];
  frameworkOptions: FilterOption[];
  levelSel: string[];
  setLevelSel: (values: string[]) => void;
  themeSel: string[];
  setThemeSel: (values: string[]) => void;
  frameworkSel: string[];
  setFrameworkSel: (values: string[]) => void;
  // Predicate applying the current selection to any lab, so the same filter
  // controls drive both the My Labs and ARENA Labs grids.
  matchesFilters: (lab: Lab) => boolean;
};

const optionValues = (options: FilterOption[]): string[] => options.map(o => o.value);

// Derives the Level/Theme/Framework filter options for the home labs grid and
// returns the labs matching the active selection.
//
// Selection is stored as the set of DESELECTED values (empty = all selected),
// resolved during render. That gives two things: (a) the first frame already
// shows everything selected — no empty-state flash — and (b) a brand-new
// dimension value (e.g. the framework of a freshly generated lab) defaults to
// visible instead of being silently filtered out.
export const useLabFilters = (labs: Lab[] | undefined): LabFilters => {
  const { levelOptions, themeOptions, frameworkOptions } = useMemo(() => {
    const list = labs ?? [];
    const levelsPresent = new Set(list.map(labLevel));
    return {
      // Levels keep the canonical L1–L4 order; themes/frameworks get friendly labels.
      levelOptions: DIFFICULTY_OPTIONS.filter(d => levelsPresent.has(d)).map(d => ({ value: d, label: d })),
      themeOptions: [...new Set(list.map(labTheme))].map(v => ({ value: v, label: titleCase(v) })),
      frameworkOptions: [...new Set(list.map(labFramework))].map(v => ({
        value: v,
        label: FRAMEWORK_LABELS[v] ?? titleCase(v),
      })),
    };
  }, [labs]);

  const [levelOff, setLevelOff] = useState<string[]>([]);
  const [themeOff, setThemeOff] = useState<string[]>([]);
  const [frameworkOff, setFrameworkOff] = useState<string[]>([]);

  const selected = (options: FilterOption[], off: string[]): string[] =>
    optionValues(options).filter(v => !off.includes(v));
  const levelSel = selected(levelOptions, levelOff);
  const themeSel = selected(themeOptions, themeOff);
  const frameworkSel = selected(frameworkOptions, frameworkOff);

  // The chip reports the next selected set; store its complement against the
  // current options so newly-appearing values stay selected by default.
  const deselected = (options: FilterOption[], next: string[]): string[] =>
    optionValues(options).filter(v => !next.includes(v));

  const matchesFilters = (lab: Lab): boolean =>
    levelSel.includes(labLevel(lab)) && themeSel.includes(labTheme(lab)) && frameworkSel.includes(labFramework(lab));

  return {
    levelOptions,
    themeOptions,
    frameworkOptions,
    levelSel,
    setLevelSel: next => setLevelOff(deselected(levelOptions, next)),
    themeSel,
    setThemeSel: next => setThemeOff(deselected(themeOptions, next)),
    frameworkSel,
    setFrameworkSel: next => setFrameworkOff(deselected(frameworkOptions, next)),
    matchesFilters,
  };
};
