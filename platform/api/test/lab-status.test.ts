import { describe, expect, it } from 'vitest';
import { type LabInstance, LabInstanceStatusSchema, type LabInstanceStatus } from '../src/schemas/lab-instance.js';
import {
  blocksLabDeletion,
  DESTROYABLE_LAB_INSTANCE_STATUSES,
  isDestroyableLabInstanceStatus,
  isLabDeletable,
  isLabInstanceSoftDeletable,
  isLabLive,
} from '../src/schemas/lab-rules.js';
import { LabStatusSchema, type LabStatus } from '../src/schemas/lab.js';

const ALL_LAB_STATUSES = LabStatusSchema.options;
const ALL_INSTANCE_STATUSES = LabInstanceStatusSchema.options;

describe('isLabDeletable', () => {
  it('blocks deletion only while building or verifying', () => {
    const blocked: LabStatus[] = ['building', 'verifying'];
    for (const status of ALL_LAB_STATUSES) {
      expect(isLabDeletable(status)).toBe(!blocked.includes(status));
    }
  });

  it('allows deleting draft, ready, failed, and deleted labs', () => {
    expect(isLabDeletable('draft')).toBe(true);
    expect(isLabDeletable('ready')).toBe(true);
    expect(isLabDeletable('failed')).toBe(true);
    expect(isLabDeletable('deleted')).toBe(true);
  });
});

describe('isDestroyableLabInstanceStatus', () => {
  it('marks only running and failed instances as destroyable', () => {
    const destroyable: LabInstanceStatus[] = ['running', 'failed'];
    for (const status of ALL_INSTANCE_STATUSES) {
      expect(isDestroyableLabInstanceStatus(status)).toBe(destroyable.includes(status));
    }
  });

  it('excludes transient/terminal states (provisioning, destroying, destroyed)', () => {
    expect(isDestroyableLabInstanceStatus('provisioning')).toBe(false);
    expect(isDestroyableLabInstanceStatus('destroying')).toBe(false);
    expect(isDestroyableLabInstanceStatus('destroyed')).toBe(false);
    expect(DESTROYABLE_LAB_INSTANCE_STATUSES).toEqual(['running', 'failed']);
  });
});

describe('blocksLabDeletion', () => {
  it('blocks deletion for every instance status except destroyed and deleted', () => {
    for (const status of ALL_INSTANCE_STATUSES) {
      expect(blocksLabDeletion(status)).toBe(status !== 'destroyed' && status !== 'deleted');
    }
  });

  it('does not block on instances whose infra is gone (destroyed or soft-deleted)', () => {
    expect(blocksLabDeletion('destroyed')).toBe(false);
    expect(blocksLabDeletion('deleted')).toBe(false);
    expect(blocksLabDeletion('provisioning')).toBe(true);
    expect(blocksLabDeletion('running')).toBe(true);
    expect(blocksLabDeletion('destroying')).toBe(true);
    expect(blocksLabDeletion('failed')).toBe(true);
  });
});

describe('isLabLive', () => {
  const userInstance = (status: LabInstanceStatus): Pick<LabInstance, 'kind' | 'status'> => ({ kind: 'user', status });

  it('is live exactly when a user instance is non-terminal', () => {
    for (const status of ALL_INSTANCE_STATUSES) {
      const expected = status !== 'destroyed' && status !== 'failed' && status !== 'deleted';
      expect(isLabLive([userInstance(status)])).toBe(expected);
    }
  });

  it('ignores validation instances and empty lists', () => {
    expect(isLabLive([])).toBe(false);
    expect(isLabLive([{ kind: 'validation', status: 'running' }])).toBe(false);
  });
});

describe('isLabInstanceSoftDeletable', () => {
  it('allows soft-delete only for destroyed instances', () => {
    for (const status of ALL_INSTANCE_STATUSES) {
      expect(isLabInstanceSoftDeletable(status)).toBe(status === 'destroyed');
    }
  });
});
