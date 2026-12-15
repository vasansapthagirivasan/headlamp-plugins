import { describe, expect, it } from 'vitest';
import { layoutLanes, RAIL, relatedIds, relatedObjects } from './lanes';
import { buildTree, nodeId } from './tree';
import { ApplicationJson } from './types';
import { networkEdges, viewTree } from './view';

const app: ApplicationJson = {
  metadata: { name: 'shop', namespace: 'argocd' },
  status: {
    resources: [
      { kind: 'Deployment', group: 'apps', name: 'web', namespace: 'ns' },
      { kind: 'Service', name: 'web', namespace: 'ns' },
      { kind: 'ConfigMap', name: 'web-conf', namespace: 'ns' },
      { kind: 'ConfigMap', name: 'other', namespace: 'ns' },
      { kind: 'ServiceAccount', name: 'web-sa', namespace: 'ns' },
    ],
  },
};
const template = {
  metadata: { labels: { app: 'web' } },
  spec: {
    serviceAccountName: 'web-sa',
    containers: [{ name: 'c', envFrom: [{ configMapRef: { name: 'web-conf' } }] }],
  },
};
const live = {
  objects: [
    {
      kind: 'Deployment',
      metadata: { name: 'web', namespace: 'ns' },
      spec: { template },
    },
    {
      kind: 'Service',
      metadata: { name: 'web', namespace: 'ns' },
      spec: { selector: { app: 'web' } },
    },
  ],
  jobs: [],
  replicaSets: [
    {
      metadata: {
        name: 'web-1',
        namespace: 'ns',
        ownerReferences: [{ kind: 'Deployment', name: 'web' }],
      },
      spec: { template },
    },
  ],
  pods: [
    {
      metadata: {
        name: 'web-1-a',
        namespace: 'ns',
        labels: { app: 'web' },
        ownerReferences: [{ kind: 'ReplicaSet', name: 'web-1' }],
      },
      spec: template.spec,
      status: { phase: 'Running' },
    },
  ],
};
const size = { w: 100, h: 40, colGap: 20, rowGap: 10 };

describe('lanes', () => {
  const tree = buildTree(app, live as never);
  const view = viewTree(tree, { collapsed: new Set(['config', 'access']), foldPods: false });

  it('keeps the workload flow left and the supporting objects in one rail', () => {
    const l = layoutLanes(view, null, size, () => size.h);
    expect(l.lanes.map(x => `${x.label}${x.side ? '*' : ''} ${x.count ?? '-'}`)).toEqual([
      'Application -',
      'Deployments 1',
      'ReplicaSets 1',
      'Pods 1',
      'Supporting objects* 4',
    ]);
    const rail = l.rail!;
    expect(rail.x).toBe(4 * 120);
    // Networking is open (one row), Config is folded (two ConfigMaps), Access has one object.
    expect(rail.sections.map(s => `${s.category} ${s.group ? 'folded' : s.rows.length}`)).toEqual([
      'networking 1',
      'config folded',
      'access 1',
    ]);
    const [net, config] = rail.sections;
    expect(net.y).toBe(l.top);
    expect(config.y).toBe(net.y + net.height + RAIL.gap);
    expect(config.members.map(m => m.name).sort()).toEqual(['other', 'web-conf']);
    // Lines attach to a row of the rail and to a folded section's header.
    const svc = l.slots.get(nodeId('Service', 'web', 'ns', ''))!;
    expect(svc).toEqual({ x: 4 * 120, y: l.top + RAIL.head, w: RAIL.w, h: RAIL.row });
    expect(l.slots.get('group:config')!.h).toBe(RAIL.head);
    expect(l.height).toBeGreaterThanOrEqual(rail.sections[2].y + rail.sections[2].height);
    // No line from the app to the rail.
    expect(l.edges.some(e => e.to.node.id === 'group:config')).toBe(false);
  });

  it('shows only the rail sections with something to show when filtering', () => {
    const visible = new Set([view.root, nodeId('Service', 'web', 'ns', '')]);
    const l = layoutLanes(view, visible, size, () => size.h);
    expect(l.rail!.sections.map(s => s.category)).toEqual(['networking']);
  });

  it('relates a workload to what it uses and what exposes it, and back', () => {
    const links = networkEdges(view, tree, live as never);
    const dep = nodeId('Deployment', 'web', 'ns', 'apps');
    const rel = relatedIds(view, tree, links, dep);
    // web-conf sits in the collapsed Config group, so the group lights up; the lone
    // ServiceAccount is never folded.
    expect([...rel].sort()).toEqual(
      ['/Service/ns/web', '/ServiceAccount/ns/web-sa', 'group:config'].sort()
    );
    const back = relatedIds(view, tree, links, nodeId('ConfigMap', 'web-conf', 'ns', ''));
    expect(back.has(dep)).toBe(true);
  });

  it('lists related objects with how they relate, including ones outside the app', () => {
    const links = networkEdges(view, tree, live as never);
    const dep = nodeId('Deployment', 'web', 'ns', 'apps');
    const rel = relatedObjects(tree, links, dep).map(
      r => `${r.relation} ${r.kind}/${r.name}${r.node ? '' : ' (outside)'}`
    );
    expect(rel.sort()).toEqual(
      ['exposed by Service/web', 'uses ConfigMap/web-conf', 'uses ServiceAccount/web-sa'].sort()
    );
    const svc = relatedObjects(tree, links, nodeId('Service', 'web', 'ns', '')).map(
      r => `${r.relation} ${r.kind}/${r.name}`
    );
    expect(svc).toEqual(['sends traffic to Deployment/web']);
  });
});
