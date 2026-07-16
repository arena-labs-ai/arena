import { LEVELS, type CatalogGroup, type ItemState, type Level, type Selection } from '../../lib/refine-lab-data.js';

// Snap a difficulty onto a capability that may not author every level: the
// highest authored level at or below the target (`available` is L1→L4 ordered).
export const clampLevel = (target: Level, available: readonly Level[]): Level => {
  if (available.includes(target)) return target;
  const targetIdx = LEVELS.indexOf(target);
  const atOrBelow = available.filter(level => LEVELS.indexOf(level) <= targetIdx);
  return atOrBelow[atOrBelow.length - 1] ?? available[0] ?? LEVELS[0];
};

// The level a freshly-enabled item takes: a vulnerability inherits the lab-wide
// difficulty (clamped to what it authors); other axes keep their current level.
export type EnabledLevel = (id: string, current: Level) => Level;
export const makeEnabledLevel =
  (difficulty: Level, levelsById: Map<string, readonly Level[]>): EnabledLevel =>
  (id, current) =>
    id.startsWith('exploit/') ? clampLevel(difficulty, levelsById.get(id) ?? LEVELS) : current;

// Merge a partial patch onto one item (defaulting a missing item to unselected/L1).
export const patchItem = (selection: Selection, id: string, patch: Partial<ItemState>): Selection => {
  const current = selection[id] ?? { selected: false, level: LEVELS[0] };
  return { ...selection, [id]: { ...current, ...patch } };
};

// Flip one item's selected flag; a newly-selected item takes its enabled level.
export const toggleItem = (selection: Selection, id: string, enabledLevel: EnabledLevel): Selection => {
  const current = selection[id] ?? { selected: false, level: LEVELS[0] };
  const selected = !current.selected;
  return { ...selection, [id]: { selected, level: selected ? enabledLevel(id, current.level) : current.level } };
};

// Set the selected flag on many ids at once (used by the section select-all).
export const setManySelected = (
  selection: Selection,
  ids: readonly string[],
  selected: boolean,
  enabledLevel: EnabledLevel,
): Selection => {
  const next = { ...selection };
  for (const id of ids) {
    const current = next[id] ?? { selected: false, level: LEVELS[0] };
    next[id] = { selected, level: selected ? enabledLevel(id, current.level) : current.level };
  }
  return next;
};

export const clampLabWideSelection = (selection: Selection, max: Level): Selection => {
  let changed = false;
  const next = { ...selection };
  for (const [id, state] of Object.entries(selection)) {
    if (id.startsWith('exploit/') || !state.selected) continue;
    if (LEVELS.indexOf(state.level) > LEVELS.indexOf(max)) {
      next[id] = { ...state, level: max };
      changed = true;
    }
  }
  return changed ? next : selection;
};
// Restamp every selected vulnerability to a new difficulty (clamped per capability).
export const restampDifficulty = (
  selection: Selection,
  vulnGroups: readonly CatalogGroup[],
  level: Level,
): Selection => {
  const next = { ...selection };
  for (const group of vulnGroups)
    for (const item of group.items) {
      const current = next[item.id];
      if (current?.selected) next[item.id] = { ...current, level: clampLevel(level, item.levels) };
    }
  return next;
};
