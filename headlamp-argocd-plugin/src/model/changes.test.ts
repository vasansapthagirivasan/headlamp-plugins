import { describe, expect, it } from 'vitest';
import { fieldOwners, fieldPaths, suspectChanges } from './changes';

describe('managed fields', () => {
  const entries = [
    {
      manager: 'argocd-controller',
      operation: 'Apply',
      time: '2026-01-01T10:00:00Z',
      fieldsV1: {
        'f:spec': {
          'f:replicas': {},
          'f:template': {
            'f:spec': { 'f:containers': { 'k:{"name":"web"}': { '.': {}, 'f:image': {} } } },
          },
        },
      },
    },
    {
      manager: 'kubectl-edit',
      operation: 'Update',
      time: '2026-01-02T09:00:00Z',
      fieldsV1: { 'f:spec': { 'f:replicas': {} } },
    },
    {
      manager: 'kube-controller-manager',
      operation: 'Update',
      subresource: 'status',
      time: '2026-01-02T09:01:00Z',
      fieldsV1: { 'f:status': { 'f:replicas': {} } },
    },
  ];
  it('flattens fieldsV1 into readable paths', () => {
    expect(fieldPaths(entries[0].fieldsV1)).toEqual([
      'spec.replicas',
      'spec.template.spec.containers[name=web].image',
    ]);
  });
  it('lists managers newest first and flags changes made after Argo CD applied', () => {
    const owners = fieldOwners(entries);
    expect(owners.map(o => o.manager)).toEqual([
      'kube-controller-manager',
      'kubectl-edit',
      'argocd-controller',
    ]);
    expect(suspectChanges(owners).map(o => `${o.manager}:${o.fields}`)).toEqual([
      'kubectl-edit:spec.replicas',
    ]);
  });
});
