import type { MouseEvent } from 'react';
import {
  axisAngle,
  GRID_COLOR,
  GRID_LINE_WIDTH,
  OUTER_RING_WIDTH,
  RINGS,
  SHADOW_COLOR,
  SHADOW_DX,
  SHADOW_DY,
} from './radar-geometry.js';
import { cn } from '../../lib/cn.js';

// A single radar that plots one coverage polygon over the axis grid — the
// dashboard/labs/refine charts. See radar-exploded.tsx for the about-page
// exploded-wedge diagram.

type CoverageRadarProps = {
  values: number[];
  size?: number;
  labels?: string[];
  responsive?: boolean;
  className?: string;
  // When set, axes become hoverable: the spoke nearest the cursor fires
  // onAxisHover(index) and leaving the chart fires onAxisHover(null). In this
  // mode the always-on labels are dropped — only activeAxis's label is drawn,
  // as an on-hover tooltip. activeAxis highlights that spoke + dot + label.
  onAxisHover?: (index: number | null) => void;
  activeAxis?: number | null;
};

// Deterministic radar shape from a seed (e.g. a lab id), so the same lab always
// renders the same chart wherever it appears.
export const radarValuesFromSeed = (seed: string): number[] => {
  let hash = 0;
  for (const char of seed) hash = (hash * 31 + char.charCodeAt(0)) >>> 0;
  return Array.from({ length: 16 }, () => {
    hash = (hash * 1103515245 + 12345) >>> 0;
    return 0.3 + (hash % 1000) / 1000 / 1.4;
  });
};

// ── Tunable radar styling (all distances are in viewBox units, not px, so they
//    scale with the rendered chart). The grid + shadow tokens are shared with
//    the about-page radar via ./radar-geometry. ────────────────────────────────

// Data polygon (the plotted shape)
const DATA_STROKE = 'var(--color-bench-accent)';
const DATA_FILL = 'color-mix(in srgb, var(--color-bench-accent) 22%, transparent)';
const DATA_LINE_WIDTH = 1;
const DOT_RADIUS = 1.5; // vertex dots

// Labels — sized to fit the 23-axis taxonomy, whose longest labels
// ("Config & deployment", "Hidden EP: dynamic") need room on every side.
const LABEL_INSET_RATIO = 0.26; // fraction of size reserved around the chart for labels
const PLAIN_INSET = 4; // inset used when there are no labels (home / view-lab radars)
const LABEL_GAP = 11; // distance from the outer ring out to the label
const LABEL_FONT_SIZE = 10;
const LABEL_COLOR = 'var(--color-bench-ink-soft)';

const vertex = (angle: number, r: number, cx: number, cy: number): string =>
  `${cx + Math.cos(angle) * r},${cy + Math.sin(angle) * r}`;

const ringPoints = (r: number, count: number, cx: number, cy: number): string =>
  Array.from({ length: count }, (_, index) => vertex(axisAngle(index, count), r, cx, cy)).join(' ');

const polygonPoints = (values: number[], radius: number, cx: number, cy: number): string =>
  values.map((value, index) => vertex(axisAngle(index, values.length), radius * value, cx, cy)).join(' ');

export const CoverageRadar = ({
  values,
  size = 272,
  labels,
  responsive,
  className,
  onAxisHover,
  activeAxis,
}: CoverageRadarProps) => {
  const half = size / 2;
  const radius = half - (labels ? size * LABEL_INSET_RATIO : PLAIN_INSET);
  const sizeProps = responsive ? {} : { width: size, height: size };
  const interactive = Boolean(onAxisHover);

  // Pick the axis nearest the cursor by angle — pure hover, no click, no dead
  // zones. Only (re)select while the cursor is over the chart grid; beyond it,
  // out in the label margin, keep the current selection. Labels are horizontal
  // text sitting off their spoke, so re-evaluating the centre angle out there
  // would snap to a neighbouring wedge as the cursor slides onto a name —
  // holding the selection lets the user read the label without it swapping or
  // flickering. onMouseLeave is the sole clear.
  const handleMove = (event: MouseEvent<SVGSVGElement>) => {
    if (!onAxisHover) return;
    const rect = event.currentTarget.getBoundingClientRect();
    const pointerX = ((event.clientX - rect.left) / rect.width) * size - half;
    const pointerY = ((event.clientY - rect.top) / rect.height) * size - half;
    if (Math.hypot(pointerX, pointerY) > radius) return;
    const angle = Math.atan2(pointerY, pointerX) + Math.PI / 2;
    const count = values.length;
    const nearest = ((Math.round((angle / (Math.PI * 2)) * count) % count) + count) % count;
    onAxisHover(nearest);
  };

  return (
    <svg
      viewBox={`0 0 ${size} ${size}`}
      // Labels sit outside the grid; let them spill past the viewBox edge
      // rather than clipping the first/last few characters of long ones.
      // Cursor stays the default arrow even when interactive — the radar is
      // hover-to-reveal, not clickable, so a pointer cursor would mislead.
      className={cn('block', labels && 'overflow-visible', responsive && 'h-auto w-full', className)}
      // Expose the axis text to assistive tech only on static label charts.
      // Label-less charts are decorative, and the interactive (hover) chart
      // renders labels one-at-a-time on mouse hover with no focus path — so it's
      // effectively decorative for AT and is hidden rather than exposing an
      // empty graphic. (Hero radar values are MOCK/decorative anyway.)
      aria-hidden={labels && !interactive ? undefined : true}
      onMouseMove={onAxisHover ? handleMove : undefined}
      onMouseLeave={onAxisHover ? () => onAxisHover(null) : undefined}
      {...sizeProps}
    >
      <polygon points={ringPoints(radius, values.length, half + SHADOW_DX, half + SHADOW_DY)} fill={SHADOW_COLOR} />
      <polygon
        points={ringPoints(radius, values.length, half, half)}
        fill="var(--color-bench-card)"
        stroke={GRID_COLOR}
        strokeWidth={OUTER_RING_WIDTH}
      />
      {Array.from({ length: RINGS - 1 }, (_, ring) => (
        <polygon
          key={ring}
          points={ringPoints((radius / RINGS) * (ring + 1), values.length, half, half)}
          fill="none"
          stroke={GRID_COLOR}
          strokeWidth={GRID_LINE_WIDTH}
        />
      ))}
      {values.map((_, index) => {
        const angle = axisAngle(index, values.length);
        const active = activeAxis === index;
        return (
          <line
            key={index}
            x1={half}
            y1={half}
            x2={half + Math.cos(angle) * radius}
            y2={half + Math.sin(angle) * radius}
            stroke={active ? DATA_STROKE : GRID_COLOR}
            strokeWidth={active ? GRID_LINE_WIDTH * 2 : GRID_LINE_WIDTH}
          />
        );
      })}
      {/* Non-interactive so the overlay + dots don't swallow mousemove from the
          spoke hit-areas below (else hover only fires near the edge / after a click). */}
      <polygon
        points={polygonPoints(values, radius, half, half)}
        fill={DATA_FILL}
        stroke={DATA_STROKE}
        strokeWidth={DATA_LINE_WIDTH}
        strokeLinejoin="round"
        style={{ pointerEvents: 'none' }}
      />
      {values.map((value, index) => {
        const angle = axisAngle(index, values.length);
        return (
          <circle
            key={index}
            cx={half + Math.cos(angle) * radius * value}
            cy={half + Math.sin(angle) * radius * value}
            r={activeAxis === index ? DOT_RADIUS * 1.8 : DOT_RADIUS}
            fill={DATA_STROKE}
            style={{ pointerEvents: 'none' }}
          />
        );
      })}
      {labels?.map((label, index) => {
        // Interactive radars hide the always-on labels and surface only the
        // hovered spoke's name as a tooltip; static radars draw all labels.
        if (interactive && activeAxis !== index) return null;
        const angle = axisAngle(index, labels.length);
        const x = half + Math.cos(angle) * (radius + LABEL_GAP);
        const y = half + Math.sin(angle) * (radius + LABEL_GAP);
        const cos = Math.cos(angle);
        const anchor = cos > 0.1 ? 'start' : cos < -0.1 ? 'end' : 'middle';
        const active = activeAxis === index;
        return (
          // Keyed by axis position, not label: two axes can humanize to the
          // same text (e.g. the exploit + identity "Session Management" axes).
          <g
            key={index}
            onMouseEnter={onAxisHover ? () => onAxisHover(index) : undefined}
            style={onAxisHover ? { cursor: 'pointer' } : undefined}
          >
            {/* Invisible hit target so the thin label text is easy to hover. */}
            {onAxisHover && <circle cx={x} cy={y} r={LABEL_GAP * 1.6} fill="transparent" />}
            <text
              x={x}
              y={y}
              dy="0.32em"
              textAnchor={anchor}
              fontSize={LABEL_FONT_SIZE}
              fill={active ? DATA_STROKE : LABEL_COLOR}
              fontWeight={active ? 600 : undefined}
              className="font-bench-sans"
            >
              {label}
            </text>
          </g>
        );
      })}
    </svg>
  );
};
