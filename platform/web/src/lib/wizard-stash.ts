import { z } from 'zod';
import { asOption, readLoginStash, writeLoginStash } from './login-stash.js';
import { LEVELS, type Level, type RadarAxis, type Selection } from './refine-lab-data.js';
import {
  COVERAGE_PRESETS,
  COVERAGE_PRESET_LABELS,
  CUSTOM_PRESET,
  FRAMEWORK_OPTIONS,
  fractionToLevel,
  litExploitCategories,
  matchPreset,
  SIZE_OPTIONS,
  sizeForRadar,
  THEME_OPTIONS,
  type WizardSelections,
} from './wizard-config.js';

const PENDING_WIZARD_KEY = 'arena.pendingWizardConfig';
const PENDING_REFINE_KEY = 'arena.pendingRefineSelection';

const LEGACY_STACK_TO_FRAMEWORK: Record<string, (typeof FRAMEWORK_OPTIONS)[number]> = {
  'react-express': 'express',
  'vue-fastapi': 'fastapi',
  'vanilla-flask': 'flask',
};

const PersistedWizardSchema = z
  .object({
    preset: z.string(),
    size: z.string(),
    theme: z.string(),
    framework: z.string(),
    stack: z.string(),
    radarValues: z.array(z.number().min(0).max(1)),
    exploitPicks: z.array(z.string().nullable()),
    customPreset: z.boolean(),
  })
  .partial();

export const persistWizardSelections = (selections: WizardSelections): void =>
  writeLoginStash(PENDING_WIZARD_KEY, selections);

export const takePersistedWizardSelections = (axisCount: number): Partial<WizardSelections> | null => {
  const parsed = PersistedWizardSchema.safeParse(readLoginStash(PENDING_WIZARD_KEY));
  if (!parsed.success) return null;

  const result: Partial<WizardSelections> = {};
  const preset = asOption(COVERAGE_PRESETS, parsed.data.preset);
  if (preset) result.preset = preset;
  const size = asOption(SIZE_OPTIONS, parsed.data.size);
  if (size) result.size = size;
  const theme = asOption(THEME_OPTIONS, parsed.data.theme);
  if (theme) result.theme = theme;
  const framework =
    asOption(FRAMEWORK_OPTIONS, parsed.data.framework) ??
    (parsed.data.stack ? LEGACY_STACK_TO_FRAMEWORK[parsed.data.stack] : undefined);
  if (framework) result.framework = framework;
  if (parsed.data.radarValues && parsed.data.radarValues.length === axisCount) {
    result.radarValues = parsed.data.radarValues;
    if (parsed.data.exploitPicks?.length === axisCount) result.exploitPicks = parsed.data.exploitPicks;
  }
  if (parsed.data.customPreset) result.customPreset = true;
  return result;
};

export const persistWizardAsRefine = (selections: WizardSelections, axes: readonly RadarAxis[]): void => {
  const { preset, size, theme, framework, radarValues, exploitPicks, customPreset } = selections;
  const values = radarValues ?? [];
  const picks = exploitPicks ?? [];
  const selection: Record<string, { selected: boolean; level: string }> = {};
  axes.forEach((axis, index) => {
    const level = fractionToLevel(values[index] ?? 0);
    if (!level) return;
    const id = axis.isExploit ? picks[index] : axis.rollId;
    if (!id) return;
    selection[id] = { selected: true, level };
  });
  const routesId = 'scale/enumerated-routes';
  const routesCurrent = asOption(SIZE_OPTIONS, selection[routesId]?.level);
  selection[routesId] = { selected: true, level: routesCurrent ?? size };
  const exploitLevels = axes.flatMap((axis, index) => (axis.isExploit ? [fractionToLevel(values[index] ?? 0)] : []));
  const difficulty = exploitLevels.reduce<Level>(
    (max, level) => (level && LEVELS.indexOf(level) > LEVELS.indexOf(max) ? level : max),
    LEVELS[0],
  );
  const label = customPreset ? 'Custom scope' : COVERAGE_PRESET_LABELS[preset];
  const name = `${label} — ${theme.replace(/_/g, ' ')}`;
  writeLoginStash(PENDING_REFINE_KEY, { selection, difficulty, theme, framework, name });
};

export const persistRefineAsWizard = (
  axes: readonly RadarAxis[],
  radarValues: readonly number[],
  exploitPicks: readonly (string | null)[],
  theme: (typeof THEME_OPTIONS)[number],
  framework: (typeof FRAMEWORK_OPTIONS)[number],
  forceCustom = false,
): void => {
  const matched = matchPreset(litExploitCategories(axes, radarValues));
  const selections: WizardSelections = {
    preset: matched === CUSTOM_PRESET ? 'core' : matched,
    size: sizeForRadar(axes, radarValues),
    theme,
    framework,
    radarValues: [...radarValues],
    exploitPicks: [...exploitPicks],
    customPreset: forceCustom || matched === CUSTOM_PRESET,
  };
  writeLoginStash(PENDING_WIZARD_KEY, selections);
};

export type PendingRefine = {
  selection: Selection;
  difficulty: Level;
  theme: (typeof THEME_OPTIONS)[number];
  framework: (typeof FRAMEWORK_OPTIONS)[number];
  name: string;
};

export const persistRefine = (pending: PendingRefine): void => writeLoginStash(PENDING_REFINE_KEY, pending);

const SelectionMapSchema = z.record(z.string(), z.object({ selected: z.boolean(), level: z.enum(LEVELS) }));

const PersistedRefineSchema = z
  .object({
    selection: SelectionMapSchema,
    difficulty: z.string(),
    theme: z.string(),
    framework: z.string(),
    name: z.string(),
  })
  .partial();

export const takePersistedRefine = (levelsById: Map<string, readonly Level[]>): Partial<PendingRefine> | null => {
  const data = readLoginStash(PENDING_REFINE_KEY);
  const parsed = PersistedRefineSchema.safeParse(data);
  if (!parsed.success) return null;

  const result: Partial<PendingRefine> = {};
  const selectionData = parsed.data.selection ?? SelectionMapSchema.safeParse(data).data;
  if (selectionData) {
    const restored: Selection = {};
    for (const [id, value] of Object.entries(selectionData)) {
      if (value && levelsById.get(id)?.includes(value.level)) restored[id] = value;
    }
    if (Object.keys(restored).length > 0) result.selection = restored;
  }
  const difficulty = asOption(LEVELS, parsed.data.difficulty);
  if (difficulty) result.difficulty = difficulty;
  const theme = asOption(THEME_OPTIONS, parsed.data.theme);
  if (theme) result.theme = theme;
  const framework = asOption(FRAMEWORK_OPTIONS, parsed.data.framework);
  if (framework) result.framework = framework;
  if (parsed.data.name !== undefined) result.name = parsed.data.name.slice(0, 200);

  return Object.keys(result).length > 0 ? result : null;
};
