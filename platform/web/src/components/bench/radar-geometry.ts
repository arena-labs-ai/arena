// Angle math + grid/shadow tokens shared by both radars (radar-coverage.tsx and
// radar-exploded.tsx) so they read as the same family.

/** Angle (radians) of axis `index` of `count`, measured clockwise from the top. */
export const axisAngle = (index: number, count: number): number => (index / count) * Math.PI * 2 - Math.PI / 2;

/** Polar → cartesian around (cx, cy). */
export const polar = (angle: number, r: number, cx: number, cy: number): [number, number] => [
  cx + Math.cos(angle) * r,
  cy + Math.sin(angle) * r,
];

// Drop shadow — a solid (non-blurred) offset copy of the chart face behind the
// white fill. Themes with the page rather than a soft blur.
export const SHADOW_DX = 7.5;
export const SHADOW_DY = 7.5;
export const SHADOW_COLOR = 'var(--color-bench-shadow)';

// Grid (rings + spokes)
export const GRID_COLOR = 'var(--color-bench-ink)';
export const OUTER_RING_WIDTH = 1; // outer boundary stroke
export const GRID_LINE_WIDTH = 0.6; // inner rings + spokes stroke

// Concentric grid rings — one per intensity level (L1…L4).
export const RINGS = 4;
