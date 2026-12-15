import { describe, expect, it } from 'vitest';
import { eventCount, eventTime, treeWarnings } from './events';
import { buildTree } from './tree';
import { ApplicationJson } from './types';

const app: ApplicationJson = {
  metadata: { name: 'web', namespace: 'argocd' },
  spec: { destination: { namespace: 'shop' } },
  status: {
    resources: [{ kind: 'Deployment', group: 'apps', name: 'web', namespace: 'shop' }],
  },
};
const live = {
  objects: [],
  jobs: [],
  replicaSets: [
    {
      metadata: {
        name: 'web-1',
        namespace: 'shop',
        ownerReferences: [{ kind: 'Deployment', name: 'web' }],
      },
    },
  ],
  pods: [
    {
      metadata: {
        name: 'web-1-a',
        namespace: 'shop',
        ownerReferences: [{ kind: 'ReplicaSet', name: 'web-1' }],
      },
      status: { phase: 'Pending' },
    },
  ],
};

const ev = (name: string, kind: string, type: string, time: string, extra: object = {}) => ({
  type,
  reason: 'R',
  involvedObject: { kind, name, namespace: 'shop' },
  lastTimestamp: time,
  metadata: { namespace: 'shop' },
  ...extra,
});

describe('events', () => {
  it('reads time and count from core or series fields', () => {
    expect(eventCount({ metadata: {}, count: 3 })).toBe(3);
    expect(eventCount({ metadata: {}, series: { count: 7 } })).toBe(7);
    expect(
      eventTime({ metadata: {}, series: { lastObservedTime: 't2' }, lastTimestamp: 't1' })
    ).toBe('t2');
  });
  it('keeps warnings of the tree objects only, newest first', () => {
    const tree = buildTree(app, live as never);
    const out = treeWarnings(
      [
        ev('web-1-a', 'Pod', 'Warning', '2026-01-01T10:00:00Z'),
        ev('web', 'Deployment', 'Warning', '2026-01-01T11:00:00Z'),
        ev('web-1-a', 'Pod', 'Normal', '2026-01-01T12:00:00Z'),
        ev('other', 'Pod', 'Warning', '2026-01-01T12:00:00Z'),
      ],
      tree
    );
    expect(out.map(e => `${e.involvedObject!.kind}/${e.involvedObject!.name}`)).toEqual([
      'Deployment/web',
      'Pod/web-1-a',
    ]);
  });
});
