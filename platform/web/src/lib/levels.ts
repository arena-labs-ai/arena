// The four intensity levels shared across the bench: lab configuration
// (refine-lab) and the benchmark capability ladder (about).
export const LEVELS = ['L1', 'L2', 'L3', 'L4'] as const;
export type Level = (typeof LEVELS)[number];
