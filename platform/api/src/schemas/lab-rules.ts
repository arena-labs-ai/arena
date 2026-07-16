import type { LabInstance, LabInstanceStatus } from './lab-instance.js';
import type { LabStatus } from './lab.js';

export const isLabDeletable = (status: LabStatus): boolean => status !== 'building' && status !== 'verifying';

// Runtime "live" state is derived, never stored: a built lab is live while it
// has any non-terminal user instance (provisioning/running/destroying). The UI
// shows Live in that case, otherwise the lab's stored status (e.g. Ready).
export const isLabLive = (instances: ReadonlyArray<Pick<LabInstance, 'kind' | 'status'>>): boolean =>
  instances.some(
    instance =>
      instance.kind === 'user' &&
      instance.status !== 'destroyed' &&
      instance.status !== 'failed' &&
      instance.status !== 'deleted',
  );

// Instances we can tear down right now: 'running' is up, and 'failed' may hold
// partial/leftover infra from a failed apply or destroy. These are the statuses the
// manual destroy endpoint accepts and that the lab-delete cascade tears down — and
// the same set the delete dialog warns about. ('provisioning' can't be destroyed
// mid-apply; 'destroying'/'destroyed' are already handled.)
export const DESTROYABLE_LAB_INSTANCE_STATUSES: LabInstanceStatus[] = ['running', 'failed'];

export const isDestroyableLabInstanceStatus = (status: LabInstanceStatus): boolean =>
  DESTROYABLE_LAB_INSTANCE_STATUSES.includes(status);

// A lab is soft-deletable only once every instance's infra is gone. 'destroyed'
// and 'deleted' (destroyed-then-hidden) both qualify; any other status blocks.
export const blocksLabDeletion = (status: LabInstanceStatus): boolean => status !== 'destroyed' && status !== 'deleted';

// An instance can be soft-deleted (hidden from view) only once its infra is gone.
export const isLabInstanceSoftDeletable = (status: LabInstanceStatus): boolean => status === 'destroyed';
