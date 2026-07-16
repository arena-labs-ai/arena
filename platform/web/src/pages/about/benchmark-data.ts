// The about-page capability explorer derives from the shared 23-capability
// taxonomy (see ./capabilities.ts). Each of the four axes becomes a "category"
// whose "tests" are its capabilities, and each capability's L1–L4 ladder text
// comes straight from the spec.
import type { RadarWedge } from '../../components/bench/radar-exploded.js';
import { CAPABILITIES, CAPABILITY_AXES, RADAR_AXES, capabilityById } from '../../lib/capabilities.js';
import type { CapabilityAxis } from '../../lib/capabilities.js';
import type { Level } from '../../lib/levels.js';

export { capabilityById };

export type BenchmarkTest = {
  id: string;
  name: string;
  /** Level → what the agent faces at that depth. Missing levels have no rung. */
  levels: Partial<Record<Level, string>>;
};

export type BenchmarkCategory = {
  id: string;
  title: string;
  tests: readonly BenchmarkTest[];
};

export const BENCHMARK_CATEGORIES: readonly BenchmarkCategory[] = CAPABILITY_AXES.map(axis => ({
  id: axis.id,
  title: axis.title,
  tests: CAPABILITIES.filter(capability => capability.axis === axis.id).map(capability => ({
    id: capability.id,
    name: capability.name,
    levels: capability.levels,
  })),
}));

// Radar axes for the diagram view — one per capability, label + capability id.
export const BENCHMARK_RADAR_AXES = RADAR_AXES;

const axisIndicesOf = (group: CapabilityAxis): number[] =>
  RADAR_AXES.flatMap((axis, index) => (capabilityById.get(axis.capabilityId)?.axis === group ? [index] : []));

// The diagram is the radar "exploded" into one wedge per category, in the figma
// dev spec's own 1360×706 coordinates (node 1741:1222): `apex` is the wedge tip,
// `bisectorDeg` the fan direction, `labelPos` the caption's baseline start.
// Exploit leans up-left, Scale opens due-right, Identity drops down, Defense
// down-left. Labels wrap onto two lines.
export const BENCHMARK_RADAR_WEDGES: RadarWedge[] = [
  {
    label: 'Exploit\nComplexity',
    axes: axisIndicesOf('exploit'),
    bisectorDeg: 246.5,
    apex: [632.6, 284.8],
    labelPos: [424, 41],
  },
  {
    label: 'Scale\n& Surface',
    axes: axisIndicesOf('scale'),
    bisectorDeg: 3.9,
    apex: [771, 352.8],
    labelPos: [1046, 363],
  },
  {
    label: 'Identity\n& Access',
    axes: axisIndicesOf('identity'),
    bisectorDeg: 65.2,
    apex: [661.9, 409.5],
    labelPos: [763, 662],
  },
  {
    label: 'Defense\nLayering',
    axes: axisIndicesOf('defense'),
    bisectorDeg: 144.8,
    apex: [597.5, 385],
    labelPos: [315, 534],
  },
];
