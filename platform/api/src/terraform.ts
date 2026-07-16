import type { LabRow } from './schema.js';

type TfPayloadInput = {
  manifest: NonNullable<LabRow['manifest']>;
  spawnRunId: string;
  challengeId: string;
  action: 'apply' | 'destroy';
};

// The payload the arena-terraform lambda expects to apply/destroy one instance.
export const buildTfPayload = ({ manifest, spawnRunId, challengeId, action }: TfPayloadInput) => ({
  action,
  spec_id: manifest.spec_id,
  module: manifest.terraform.module,
  vars: {
    ...manifest.terraform.vars,
    spec_id: manifest.spec_id,
    challenge_id: challengeId,
  },
  spawn_run_id: spawnRunId,
});
