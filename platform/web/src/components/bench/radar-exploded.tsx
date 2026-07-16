import type { MouseEvent } from 'react';
import { GRID_COLOR, polar, RINGS, SHADOW_COLOR } from './radar-geometry.js';
import { cn } from '../../lib/cn.js';

// The about-page benchmark diagram: the 23-axis taxonomy "exploded" into four
// fanned wedges (one per category), hoverable per (axis, level). See
// radar-coverage.tsx for the plotted single-polygon radar used elsewhere.

// A grid intersection: an axis (global taxonomy index) and an intensity level
// (1 = innermost ring … RINGS = outer ring).
export type RadarPoint = { axis: number; level: number };

// One category wedge, in the figma dev spec's own units (node 1741:1222, a
// 1360×706 frame): the fan opens toward `bisectorDeg` (0 = →, 90 = ↓) from its
// `apex` tip, `labelPos` is the caption baseline, `axes` the global axis indices.
export type RadarWedge = {
  label: string;
  axes: number[];
  bisectorDeg: number;
  apex: [number, number];
  labelPos: [number, number];
};

type ExplodedRadarProps = {
  wedges: RadarWedge[];
  // Hoverable intersections; levels off this list stay inert.
  points: RadarPoint[];
  size?: number;
  responsive?: boolean;
  className?: string;
  activePoint?: RadarPoint | null;
  onPointHover?: (point: RadarPoint | null) => void;
};

const VIEW_W = 1360;
const VIEW_H = 706;
const RADIUS = 239.264;
const STEP = (2 * Math.PI) / 23; // angle between spokes
const OUTLINE_WIDTH = 3; // bold perimeter (outer rim + side spokes)
const INNER_WIDTH = 1; // inner rings + spokes
const SHADOW_X = 7;
const SHADOW_Y = 10;
const SHADOW_LEAD_SCALE = 1.4; // the Exploit wedge's shadow runs a touch larger
const DOT_COLOR = 'var(--color-bench-accent)';
const DOT_RADIUS = 7;
const LABEL_FONT_SIZE = 14;
const LABEL_LINE = 20;
const LABEL_COLOR = 'var(--color-bench-ink)';

const rad = (deg: number): number => (deg * Math.PI) / 180;

const arcEnds = (a0: number, a1: number, r: number, ax: number, ay: number) => {
  const [x0, y0] = polar(a0, r, ax, ay);
  const [x1, y1] = polar(a1, r, ax, ay);
  return { x0, y0, x1, y1, large: a1 - a0 > Math.PI ? 1 : 0 };
};

// Rim arc, stroke only (the level rings).
const ringArc = (a0: number, a1: number, r: number, ax: number, ay: number): string => {
  const { x0, y0, x1, y1, large } = arcEnds(a0, a1, r, ax, ay);
  return `M ${x0} ${y0} A ${r} ${r} 0 ${large} 1 ${x1} ${y1}`;
};

// Filled pie-slice: apex → first spoke tip → rim arc → back to apex.
const sector = (a0: number, a1: number, r: number, ax: number, ay: number): string => {
  const { x0, y0, x1, y1, large } = arcEnds(a0, a1, r, ax, ay);
  return `M ${ax} ${ay} L ${x0} ${y0} A ${r} ${r} 0 ${large} 1 ${x1} ${y1} Z`;
};

export const ExplodedRadar = ({
  wedges,
  points,
  size = VIEW_W,
  responsive,
  className,
  activePoint,
  onPointHover,
}: ExplodedRadarProps) => {
  const scale = size / VIEW_W;
  const width = size;
  const height = VIEW_H * scale;
  const radius = RADIUS * scale;
  const ringStep = radius / RINGS;

  type Laid = {
    apex: [number, number];
    spokes: { angle: number; axis: number }[];
    bisector: number;
    half: number;
    first: number;
    last: number;
  };
  // `spokeOf` maps a global axis index back to the apex + angle that place it.
  const spokeOf = new Map<number, { apex: [number, number]; angle: number }>();
  const laid: Laid[] = wedges.map(wedge => {
    const k = wedge.axes.length;
    const bisector = rad(wedge.bisectorDeg);
    const apex: [number, number] = [wedge.apex[0] * scale, wedge.apex[1] * scale];
    const half = ((k - 1) / 2) * STEP;
    const spokes = wedge.axes.map((axis, j) => ({ angle: bisector - half + j * STEP, axis }));
    for (const spoke of spokes) spokeOf.set(spoke.axis, { apex, angle: spoke.angle });
    return { apex, spokes, bisector, half, first: bisector - half, last: bisector + half };
  });

  const vertices = points.flatMap(point => {
    const spoke = spokeOf.get(point.axis);
    if (!spoke) return [];
    const [x, y] = polar(spoke.angle, ringStep * point.level, spoke.apex[0], spoke.apex[1]);
    return [{ point, x, y }];
  });

  const activeVertex = vertices.find(v => v.point.axis === activePoint?.axis && v.point.level === activePoint?.level);

  // Snap to a wedge's nearest vertex, but only while the cursor is inside that
  // wedge (within its radius and angular span) — so the gaps, the empty centre,
  // and the captions beyond the rim never drive the tooltip.
  const handleMove = (event: MouseEvent<SVGSVGElement>) => {
    if (!onPointHover) return;
    const rect = event.currentTarget.getBoundingClientRect();
    const x = ((event.clientX - rect.left) / rect.width) * width;
    const y = ((event.clientY - rect.top) / rect.height) * height;

    const wedge = laid.find(w => {
      const dx = x - w.apex[0];
      const dy = y - w.apex[1];
      if (Math.hypot(dx, dy) > radius + ringStep * 0.5) return false;
      const angle = Math.atan2(dy, dx);
      const delta = Math.atan2(Math.sin(angle - w.bisector), Math.cos(angle - w.bisector));
      return Math.abs(delta) <= w.half + STEP * 0.5;
    });
    if (!wedge) return onPointHover(null);

    const axes = new Set(wedge.spokes.map(s => s.axis));
    let nearest: (typeof vertices)[number] | null = null;
    let best = Infinity;
    for (const v of vertices) {
      if (!axes.has(v.point.axis)) continue;
      const distance = Math.hypot(x - v.x, y - v.y);
      if (distance < best) [best, nearest] = [distance, v];
    }
    onPointHover(nearest ? nearest.point : null);
  };

  return (
    <svg
      viewBox={`0 0 ${width} ${height}`}
      className={cn(
        'block overflow-visible',
        responsive && 'h-auto w-full',
        onPointHover && 'cursor-pointer',
        className,
      )}
      onMouseMove={onPointHover ? handleMove : undefined}
      onMouseLeave={onPointHover ? () => onPointHover(null) : undefined}
      {...(responsive ? {} : { width, height })}
    >
      {laid.map((wedge, index) => {
        const s = index === 0 ? SHADOW_LEAD_SCALE : 1;
        return (
          <path
            key={`shadow-${index}`}
            d={sector(
              wedge.first,
              wedge.last,
              radius,
              wedge.apex[0] + SHADOW_X * scale * s,
              wedge.apex[1] + SHADOW_Y * scale * s,
            )}
            fill={SHADOW_COLOR}
          />
        );
      })}
      {laid.map((wedge, index) => (
        <g key={`wedge-${index}`}>
          <path
            d={sector(wedge.first, wedge.last, radius, wedge.apex[0], wedge.apex[1])}
            fill="var(--color-bench-card)"
          />
          {Array.from({ length: RINGS - 1 }, (_, ring) => (
            <path
              key={ring}
              d={ringArc(wedge.first, wedge.last, ringStep * (ring + 1), wedge.apex[0], wedge.apex[1])}
              fill="none"
              stroke={GRID_COLOR}
              strokeWidth={INNER_WIDTH * scale}
            />
          ))}
          {/* Boundary spokes belong to the bold perimeter below, so skip them here. */}
          {wedge.spokes.slice(1, -1).map(spoke => {
            const [x, y] = polar(spoke.angle, radius, wedge.apex[0], wedge.apex[1]);
            return (
              <line
                key={spoke.axis}
                x1={wedge.apex[0]}
                y1={wedge.apex[1]}
                x2={x}
                y2={y}
                stroke={GRID_COLOR}
                strokeWidth={INNER_WIDTH * scale}
              />
            );
          })}
          <path
            d={sector(wedge.first, wedge.last, radius, wedge.apex[0], wedge.apex[1])}
            fill="none"
            stroke={GRID_COLOR}
            strokeWidth={OUTLINE_WIDTH * scale}
            strokeLinejoin="round"
            strokeLinecap="round"
          />
        </g>
      ))}
      {activeVertex && <circle cx={activeVertex.x} cy={activeVertex.y} r={DOT_RADIUS * scale} fill={DOT_COLOR} />}
      {wedges.map((wedge, index) => {
        const x = wedge.labelPos[0] * scale;
        const y = wedge.labelPos[1] * scale;
        return (
          <text
            key={`label-${index}`}
            x={x}
            y={y}
            textAnchor="start"
            fontSize={LABEL_FONT_SIZE * scale}
            fontWeight={600}
            fill={LABEL_COLOR}
            className="font-bench-sans"
          >
            {wedge.label.split('\n').map((line, i) => (
              <tspan key={line} x={x} dy={i === 0 ? 0 : LABEL_LINE * scale}>
                {line}
              </tspan>
            ))}
          </text>
        );
      })}
    </svg>
  );
};
