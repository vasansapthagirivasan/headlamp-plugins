import { describe, expect, it } from 'vitest';
import {
  buildRows,
  DEFAULT_FIELDS,
  facet,
  filterRows,
  listsNeeded,
  Row,
  sortRows,
} from './inventory';
import { factsOf, parseObjectId, renderedObjects, statusOf } from './release';
import { parseRefs, parseRules, readField } from './rules';
import { imagesOf, imageTag } from './running';
import { KubeTable, ReleaseJson } from './types';
import { indexWorkloads, LoadState, Workload, workloadsFrom } from './workloads';

const NOW = Date.parse('2026-06-10T12:00:00Z');

function release(
  name: string,
  over: Partial<ReleaseJson> & { objects?: string[] } = {}
): ReleaseJson {
  const { objects, ...rest } = over;
  return {
    metadata: { name, namespace: 'shop', ...(rest.metadata || {}) },
    spec: { chart: { spec: { chart: './charts/web-shop' } }, ...(rest.spec || {}) },
    status: {
      conditions: [{ type: 'Ready', status: 'True', reason: 'UpgradeSucceeded' }],
      history: [
        {
          chartName: 'web-shop',
          chartVersion: '2.4.1',
          appVersion: '5.2.0',
          status: 'deployed',
          action: 'upgrade',
          lastDeployed: '2026-06-10T10:00:00Z',
        },
        { chartName: 'web-shop', chartVersion: '2.4.0', appVersion: '5.1.3', status: 'superseded' },
      ],
      ...(objects ? { inventory: { entries: objects.map(id => ({ id, v: 'v1' })) } } : {}),
      ...(rest.status || {}),
    },
  };
}

const wl = (
  name: string,
  ready: number,
  desired: number,
  extra: Partial<Workload> = {}
): Workload => ({
  kind: 'Deployment',
  namespace: 'shop',
  name,
  ready,
  desired,
  updated: desired,
  containers: [{ name: 'web', image: 'registry.example/shop/web:2.4.1' }],
  ...extra,
});

function index(items: Workload[], state: LoadState = 'ok', kinds = ['Deployment']) {
  return indexWorkloads(
    kinds.map(k => ({
      kind: k as Workload['kind'],
      namespace: 'shop',
      state,
      items: items.filter(w => w.kind === k),
    }))
  );
}

const row = (r: ReleaseJson, items: Workload[] = [], state?: LoadState): Row =>
  buildRows(
    [r],
    index(items, state, ['Deployment', 'StatefulSet', 'DaemonSet']),
    DEFAULT_FIELDS
  )[0];

describe('release facts', () => {
  it('parses object ids, with an empty core group', () => {
    expect(parseObjectId('shop_web__ConfigMap')).toEqual({
      namespace: 'shop',
      name: 'web',
      group: '',
      kind: 'ConfigMap',
    });
    expect(parseObjectId('_admin_rbac.authorization.k8s.io_ClusterRole')?.namespace).toBe('');
    expect(parseObjectId('bad')).toBeUndefined();
    expect(renderedObjects(release('a'))).toBeNull();
  });

  it('reads chart, versions, previous and deployment', () => {
    const f = factsOf(release('a'));
    expect(f).toMatchObject({
      chart: 'web-shop',
      version: '2.4.1',
      appVersion: '5.2.0',
      previous: '2.4.0',
      previousApp: '5.1.3',
      deployedAt: '2026-06-10T10:00:00Z',
      action: 'upgrade',
    });
  });

  it('skips older entries with the same version for previous', () => {
    const r = release('a');
    r.status!.history!.splice(1, 0, { chartVersion: '2.4.1', appVersion: '5.2.0' });
    expect(factsOf(r).previous).toBe('2.4.0');
  });

  it('falls back to the chart path and reports failed actions', () => {
    const r = release('a', { status: { history: [{ chartVersion: '1.0.0', status: 'failed' }] } });
    expect(factsOf(r)).toMatchObject({ chart: 'web-shop', action: 'failed', previous: undefined });
  });

  it('maps conditions to a status', () => {
    const s = (conds: Array<[string, string, string?]>, suspend = false) =>
      statusOf({
        metadata: { name: 'a' },
        spec: { suspend },
        status: { conditions: conds.map(([type, status, reason]) => ({ type, status, reason })) },
      }).kind;
    expect(s([['Ready', 'True']])).toBe('healthy');
    expect(s([['Ready', 'False', 'UpgradeFailed']])).toBe('failed');
    expect(s([['Ready', 'Unknown', 'Progressing']])).toBe('progressing');
    expect(s([['Ready', 'False', 'DependencyNotReady']])).toBe('progressing');
    expect(
      s([
        ['Ready', 'True'],
        ['Reconciling', 'True'],
      ])
    ).toBe('progressing');
    expect(
      s([
        ['Ready', 'True'],
        ['Stalled', 'True'],
      ])
    ).toBe('failed');
    expect(s([])).toBe('unknown');
    expect(s([['Ready', 'True']], true)).toBe('suspended');
  });
});

describe('classification and Running', () => {
  it('is runtime when the object list names a workload', () => {
    const r = row(
      release('shop-a', { objects: ['shop_shop-a_apps_Deployment', 'shop_cfg__ConfigMap'] }),
      [wl('shop-a', 3, 3)]
    );
    expect(r.inclusion).toBe('runtime');
    expect(r.running).toMatchObject({ kind: 'ready', tone: 'ok', label: 'Ready 3/3' });
  });

  it('is config-only when the object list has no workload', () => {
    const r = row(release('cfg', { objects: ['shop_cfg__ConfigMap', 'shop_cfg__Secret'] }));
    expect(r.inclusion).toBe('config-only');
    expect(r.configOnly).toBe(true);
    expect(r.running.label).toBe('No workload');
  });

  it('is config-only for an empty object list', () => {
    expect(row(release('cfg', { objects: [] })).inclusion).toBe('config-only');
  });

  it('joins by release label without an object list', () => {
    const w = wl('web', 1, 2, {
      labels: {
        'helm.toolkit.fluxcd.io/name': 'shop-a',
        'helm.toolkit.fluxcd.io/namespace': 'shop',
      },
    });
    const other = wl('other', 1, 1, { labels: { 'helm.toolkit.fluxcd.io/name': 'shop-b' } });
    const r = row(release('shop-a'), [w, other]);
    expect(r.inclusion).toBe('runtime');
    expect(r.joined.workloads.map(x => x.name)).toEqual(['web']);
    expect(r.running).toMatchObject({ kind: 'ready', tone: 'warn', label: 'Ready 1/2' });
  });

  it('infers config-only for a healthy release with nothing found, runtime when failing', () => {
    expect(row(release('a')).inclusion).toBe('inferred-config');
    const failing = release('a', {
      status: { conditions: [{ type: 'Ready', status: 'False', reason: 'InstallFailed' }] },
    });
    expect(row(failing).inclusion).toBe('inferred-runtime');
    expect(row(failing).configOnly).toBe(false);
  });

  it('never calls a release config-only because its workloads could not be read', () => {
    const r = row(release('a'), [], 'forbidden');
    expect(r.configOnly).toBe(false);
    expect(r.running.kind).toBe('forbidden');
  });

  it('reports no permission for a named workload in a forbidden namespace', () => {
    const r = row(release('a', { objects: ['shop_a_apps_Deployment'] }), [], 'forbidden');
    expect(r.running).toMatchObject({ kind: 'forbidden', label: 'No permission' });
  });

  it('reports listed workloads that no longer exist', () => {
    const r = row(release('a', { objects: ['shop_gone_apps_Deployment'] }));
    expect(r.running).toMatchObject({ kind: 'none', tone: 'bad' });
    expect(r.running.reason).toContain('Deployment gone');
  });

  it('shows rollouts, scaled-to-zero, nothing ready, and untracked kinds', () => {
    const objs = { objects: ['shop_a_apps_Deployment'] };
    expect(row(release('a', objs), [wl('a', 2, 3, { updated: 1 })]).running.kind).toBe(
      'progressing'
    );
    expect(row(release('a', objs), [wl('a', 0, 0)]).running).toMatchObject({
      tone: 'idle',
      label: 'Ready 0/0',
    });
    expect(row(release('a', objs), [wl('a', 0, 2)]).running.tone).toBe('bad');
    const job = row(release('a', { objects: ['shop_nightly_batch_CronJob'] }));
    expect(job).toMatchObject({ inclusion: 'runtime' });
    expect(job.running.kind).toBe('unknown');
  });

  it('marks duplicate instances', () => {
    const rows = buildRows([release('a'), release('b')], index([]), {
      ...DEFAULT_FIELDS,
      instanceFrom: ['chart'],
    });
    expect(rows.every(r => r.duplicate)).toBe(true);
  });
});

describe('workload lists', () => {
  it('reads Table responses by column name', () => {
    const t: KubeTable = {
      kind: 'Table',
      columnDefinitions: [
        'Name',
        'Ready',
        'Up-to-date',
        'Available',
        'Age',
        'Containers',
        'Images',
      ].map(name => ({ name })),
      rows: [{ cells: ['web', '2/3', 1, 2, '1d', 'web,log', 'r/web:2.4.1,r/log:1.8'] }],
    };
    expect(workloadsFrom('Deployment', 'shop', t)).toEqual([
      {
        kind: 'Deployment',
        namespace: 'shop',
        name: 'web',
        ready: 2,
        desired: 3,
        updated: 1,
        containers: [
          { name: 'web', image: 'r/web:2.4.1' },
          { name: 'log', image: 'r/log:1.8' },
        ],
        labels: undefined,
      },
    ]);
    const ds: KubeTable = {
      kind: 'Table',
      columnDefinitions: ['Name', 'Desired', 'Current', 'Ready', 'Up-to-date'].map(name => ({
        name,
      })),
      rows: [
        { cells: ['agent', 4, 4, 3, 4], object: { metadata: { name: 'agent', namespace: 'x' } } },
      ],
    };
    expect(workloadsFrom('DaemonSet', 'shop', ds)[0]).toMatchObject({
      namespace: 'x',
      ready: 3,
      desired: 4,
      updated: 4,
    });
  });

  it('reads plain lists when the server ignores the Table format', () => {
    const list = {
      kind: 'StatefulSetList',
      items: [
        {
          metadata: { name: 'db', namespace: 'shop', labels: { a: 'b' } },
          spec: {
            replicas: 3,
            template: { spec: { containers: [{ name: 'db', image: 'r/db:16' }] } },
          },
          status: { readyReplicas: 3, updatedReplicas: 2 },
        },
      ],
    };
    expect(workloadsFrom('StatefulSet', 'shop', list)[0]).toMatchObject({
      ready: 3,
      desired: 3,
      updated: 2,
      labels: { a: 'b' },
    });
  });

  it('asks only for the kinds and namespaces the object lists name', () => {
    const needs = listsNeeded([
      release('a', {
        objects: ['shop_a_apps_Deployment', 'shop_a__Service', 'data_a-db_apps_StatefulSet'],
      }),
      release('b', { objects: ['shop_b__ConfigMap'] }),
    ]);
    expect(needs).toEqual([
      { kind: 'StatefulSet', namespace: 'data', labels: false },
      { kind: 'Deployment', namespace: 'shop', labels: false },
    ]);
  });

  it('asks for all kinds with labels for releases without an object list', () => {
    const needs = listsNeeded([release('a', { spec: { targetNamespace: 'apps' } })]);
    expect(needs.map(n => `${n.kind}|${n.namespace}|${n.labels}`)).toEqual([
      'DaemonSet|apps|true',
      'Deployment|apps|true',
      'StatefulSet|apps|true',
      'DaemonSet|shop|true',
      'Deployment|shop|true',
      'StatefulSet|shop|true',
    ]);
  });
});

describe('rules and fields', () => {
  it('parses rules with options and reports bad lines', () => {
    const { rules, errors } = parseRules(
      [
        '# comment',
        'Web shop = chart:web-shop ; client = values:global.client ; instance = values:instanceId',
        'Message queue = chart:mq-* ; version = app',
        'Tenant apps = label:tenant',
        'Everything = *',
        'broken line',
        'Bad = chart:',
        'Bad2 = name:[',
        'Bad3 = * ; colour = red',
        'Bad4 = * ; client = nope',
      ].join('\n')
    );
    expect(rules.map(r => r.software)).toEqual([
      'Web shop',
      'Message queue',
      'Tenant apps',
      'Everything',
      'Bad4',
    ]);
    expect(rules[0]).toMatchObject({
      client: ['values:global.client'],
      instance: ['values:instanceId'],
    });
    expect(rules[1]).toMatchObject({
      match: { by: 'chart', value: 'mq-', prefix: true },
      version: 'app',
    });
    expect(errors).toHaveLength(5);
  });

  it('reads fields from labels, annotations and inline values only', () => {
    const r = release('shop-a', {
      metadata: { name: 'shop-a', labels: { tenant: 'Client A' }, annotations: { owner: 'team' } },
      spec: { values: { global: { client: 'Client B', list: ['x'] }, instanceId: 7 } },
    });
    expect(readField(r, ['values:global.client'], 'c')).toEqual({
      value: 'Client B',
      from: 'values:global.client',
    });
    expect(readField(r, ['values:missing', 'label:tenant'], 'c')?.value).toBe('Client A');
    expect(readField(r, ['values:instanceId'], 'c')?.value).toBe('7');
    expect(readField(r, ['values:global.list'], 'c')).toBeUndefined();
    expect(readField(r, ['annotation:owner'], 'c')?.value).toBe('team');
    expect(readField(r, ['chart'], 'web-shop')?.value).toBe('web-shop');
    expect(parseRefs('label:a, bogus, name').errors).toHaveLength(1);
  });

  it('applies the first matching rule', () => {
    const { rules } = parseRules(
      'Web shop = chart:web-* ; client = label:tenant ; version = image\nAll = *'
    );
    const r = release('shop-a', {
      metadata: { name: 'shop-a', labels: { tenant: 'Client A' } },
      objects: ['shop_shop-a_apps_Deployment'],
    });
    const [x] = buildRows([r], index([wl('shop-a', 1, 1)]), { ...DEFAULT_FIELDS, rules });
    expect(x).toMatchObject({
      software: 'Web shop',
      client: 'Client A',
      shown: '2.4.1',
      shownFrom: 'image',
    });
  });

  it('defaults software to the chart and instance to the release name', () => {
    expect(row(release('shop-a'))).toMatchObject({
      software: 'web-shop',
      instance: 'shop-a',
      client: undefined,
    });
  });
});

describe('images', () => {
  it('takes the tag, latest, or a short digest', () => {
    expect(imageTag('registry.example:5000/a/web:2.4.1')).toBe('2.4.1');
    expect(imageTag('web')).toBe('latest');
    expect(imageTag('web@sha256:0123456789abcdef0123')).toBe('0123456789ab');
  });

  it('picks the workload named like the release and its main container', () => {
    const ws = [
      wl('shop-a-db', 1, 1, {
        kind: 'StatefulSet',
        containers: [{ name: 'db', image: 'r/db:16' }],
      }),
      wl('shop-a-web', 2, 2, {
        containers: [
          { name: 'log-agent', image: 'r/log:1.8' },
          { name: 'web', image: 'r/web:2.4.1' },
        ],
      }),
    ];
    const i = imagesOf('shop-a', ws);
    expect(i.main).toEqual({ workload: 'shop-a-web', container: 'web', image: 'r/web:2.4.1' });
    expect(i.others).toBe(2);
  });
});

describe('filters and sorting', () => {
  const rows = buildRows(
    [
      release('shop-a', { objects: ['shop_shop-a_apps_Deployment'] }),
      release('cfg', { objects: ['shop_cfg__ConfigMap'] }),
      release('old', {
        objects: ['shop_old_apps_Deployment'],
        status: {
          conditions: [{ type: 'Ready', status: 'False', reason: 'UpgradeFailed' }],
          history: [
            { chartName: 'mq', chartVersion: '3.1.0', lastDeployed: '2026-05-01T00:00:00Z' },
          ],
        },
      }),
    ],
    index([
      wl('shop-a', 3, 3),
      wl('old', 1, 2, { containers: [{ name: 'mq', image: 'r/mq:3.1.0' }] }),
    ]),
    DEFAULT_FIELDS
  );

  it('hides config-only rows unless asked', () => {
    expect(filterRows(rows, {}, NOW).map(r => r.name)).toEqual(['shop-a', 'old']);
    expect(filterRows(rows, { configOnly: true }, NOW)).toHaveLength(3);
  });

  it('filters by status, running, deployed-within and search', () => {
    expect(filterRows(rows, { status: 'failed' }, NOW).map(r => r.name)).toEqual(['old']);
    expect(filterRows(rows, { running: 'notready' }, NOW).map(r => r.name)).toEqual(['old']);
    expect(filterRows(rows, { running: 'ready' }, NOW).map(r => r.name)).toEqual(['shop-a']);
    expect(filterRows(rows, { within: '24h' }, NOW).map(r => r.name)).toEqual(['shop-a']);
    expect(filterRows(rows, { q: 'MQ 3.1' }, NOW).map(r => r.name)).toEqual(['old']);
    expect(filterRows(rows, { q: 'web:2.4.1' }, NOW).map(r => r.name)).toEqual(['shop-a']);
  });

  it('sorts by deployed time and puts the worst Running first', () => {
    expect(sortRows(rows, 'deployed', true).map(r => r.name)[0]).toBe('shop-a');
    expect(sortRows(rows, 'running', false).map(r => r.name)[0]).toBe('old');
  });

  it('counts facet values', () => {
    expect(facet(rows, r => r.software)).toEqual([
      ['mq', 1],
      ['web-shop', 2],
    ]);
  });
});
