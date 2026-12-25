// @vitest-environment node
/* eslint-disable no-magic-numbers -- test fixtures are literal manifests */
import { describe, expect, it } from 'vitest';
import { buildGraph, impactOf } from '../graph';
import { snapshotOf } from '../snapshot';
import { Workload } from '../types';
import {
  argoRelease,
  fluxHelmRelease,
  fluxKustomization,
  fluxRevision,
  helmReleases,
  inventoryRefs,
  sourceVersion,
  workloadRelease,
} from './adapters';
import { diffObjects } from './diff';
import { commitURL, compareURL, httpsOf } from './git';
import { decodeHelmRecord, fingerprint, manifestObjects } from './helm';
import { buildReleases, compare, manifestChanges, stats, timeline } from './releases';
import { ArgoApplication, FluxHelmRelease } from './types';

const SHA1 = '68657670d9131dc5bc5f538b14c1de3377d74591';
const SHA2 = 'f58c7ed8cfe28ad70701c5923fdbd0154388ea9f';

const guestbook: ArgoApplication = {
  metadata: {
    name: 'guestbook',
    namespace: 'argocd',
    annotations: { 'link.argocd.argoproj.io/release-notes': 'https://example.com/notes' },
  },
  spec: {
    source: {
      repoURL: 'https://github.com/argoproj/argocd-example-apps.git',
      path: 'guestbook',
      targetRevision: 'main',
    },
    destination: { namespace: 'shop' },
  },
  status: {
    sync: { status: 'Synced', revision: SHA2 },
    health: { status: 'Healthy' },
    history: [
      {
        id: 1,
        revision: SHA1,
        deployedAt: '2026-01-01T10:00:00Z',
        initiatedBy: { automated: true },
      },
      {
        id: 2,
        revision: SHA2,
        deployedAt: '2026-01-02T10:00:00Z',
        initiatedBy: { username: 'admin' },
      },
    ],
    resources: [
      {
        kind: 'Deployment',
        name: 'guestbook-ui',
        namespace: 'shop',
        group: 'apps',
        status: 'Synced',
      },
    ],
    summary: { images: ['gcr.io/heptio-images/ks-guestbook-demo:0.2'] },
  },
};

describe('git links', () => {
  it('normalises clone URLs and builds links for known hosts only', () => {
    expect(httpsOf('git@github.com:org/repo.git')).toBe('https://github.com/org/repo');
    expect(httpsOf('https://user@gitlab.com/org/repo/')).toBe('https://gitlab.com/org/repo');
    expect(commitURL('https://github.com/org/repo.git', SHA1)).toBe(
      `https://github.com/org/repo/commit/${SHA1}`
    );
    expect(compareURL('https://gitlab.com/org/repo', SHA1, SHA2)).toBe(
      `https://gitlab.com/org/repo/-/compare/${SHA1}...${SHA2}`
    );
    expect(commitURL('https://git.example.com/org/repo', SHA1)).toBeUndefined();
    expect(commitURL('https://github.com/org/repo', 'main')).toBeUndefined();
  });
});

describe('argo cd', () => {
  it('labels versions like the ArgoCD plugin', () => {
    expect(sourceVersion({ chart: 'podinfo', targetRevision: '6.7.1' }, undefined).label).toBe(
      'chart podinfo 6.7.1'
    );
    expect(sourceVersion({ repoURL: 'r', targetRevision: 'v2.3.0' }, SHA1).label).toBe('v2.3.0');
    expect(sourceVersion({ repoURL: 'r', targetRevision: 'main' }, SHA1).label).toBe(
      'commit 6865767'
    );
    expect(sourceVersion({ repoURL: 'r' }, undefined).label).toBe('branch HEAD');
  });
  it('builds history newest first with current and previous', () => {
    const r = argoRelease(guestbook);
    expect(r.revisions.map(x => x.label)).toEqual(['#2', '#1']);
    expect(r.current?.initiator).toBe('manual sync by admin');
    expect(r.previous?.label).toBe('#1');
    expect(r.git?.commitUrl).toContain(SHA2);
    expect(r.status).toBe('healthy');
    expect(r.notes).toEqual([{ title: 'release-notes', url: 'https://example.com/notes' }]);
    expect(r.resources?.[0]).toMatchObject({ kind: 'Deployment', status: 'Synced' });
  });
  it('records a failed sync from operationState without inventing history', () => {
    const failed = argoRelease({
      ...guestbook,
      status: {
        ...guestbook.status,
        operationState: {
          phase: 'Failed',
          message: 'one or more objects failed',
          finishedAt: '2026-01-03T00:00:00Z',
          syncResult: { revision: 'abcdef1234567' },
        },
      },
    });
    expect(failed.status).toBe('failed');
    expect(failed.revisions[0]).toMatchObject({
      state: 'failed',
      message: 'one or more objects failed',
    });
    expect(failed.current?.label).toBe('#2');
  });
});

const hr: FluxHelmRelease = {
  metadata: { name: 'podinfo', namespace: 'apps' },
  spec: { chart: { spec: { chart: 'podinfo', version: '6.9.2' } } },
  status: {
    conditions: [
      {
        type: 'Ready',
        status: 'True',
        reason: 'UpgradeSucceeded',
        message: 'Helm upgrade succeeded',
      },
    ],
    history: [
      {
        version: 2,
        name: 'podinfo',
        namespace: 'apps',
        status: 'deployed',
        chartName: 'podinfo',
        chartVersion: '6.9.2',
        appVersion: '6.9.2',
        lastDeployed: '2026-01-02T00:00:00Z',
      },
      {
        version: 1,
        name: 'podinfo',
        namespace: 'apps',
        status: 'superseded',
        chartName: 'podinfo',
        chartVersion: '6.8.0',
        appVersion: '6.8.0',
        lastDeployed: '2026-01-01T00:00:00Z',
      },
    ],
    inventory: {
      entries: [{ id: 'apps_podinfo_apps_Deployment' }, { id: 'apps_podinfo__Service' }],
    },
  },
};

describe('flux', () => {
  it('reads HelmRelease history, status and inventory', () => {
    const r = fluxHelmRelease(hr);
    expect(r.status).toBe('healthy');
    expect(r.current?.versions.map(v => v.label)).toEqual(['chart podinfo 6.9.2', 'app 6.9.2']);
    expect(r.previous?.label).toBe('v1');
    expect(r.current?.helmRecord?.name).toBe('sh.helm.release.v1.podinfo.v2');
    expect(r.resources).toEqual([
      { namespace: 'apps', name: 'podinfo', group: 'apps', kind: 'Deployment' },
      { namespace: 'apps', name: 'podinfo', group: '', kind: 'Service' },
    ]);
  });
  it('parses Kustomization revisions and failed attempts', () => {
    expect(fluxRevision(`6.9.3@sha1:${SHA1}`)).toEqual({ ref: '6.9.3', commit: SHA1 });
    expect(fluxRevision(`refs/heads/main@sha1:${SHA1}`).ref).toBe('main');
    const k = fluxKustomization(
      {
        metadata: { name: 'apps', namespace: 'flux-system' },
        spec: { path: './kustomize', sourceRef: { kind: 'GitRepository', name: 'podinfo' } },
        status: {
          lastAppliedRevision: `6.9.3@sha1:${SHA1}`,
          lastAttemptedRevision: `6.9.4@sha1:${SHA2}`,
          conditions: [
            {
              type: 'Ready',
              status: 'False',
              reason: 'BuildFailed',
              message: 'kustomize build failed',
            },
          ],
        },
      },
      [
        {
          metadata: { name: 'podinfo', namespace: 'flux-system' },
          spec: { url: 'https://github.com/stefanprodan/podinfo' },
        },
      ]
    );
    expect(k.status).toBe('failed');
    expect(k.revisions.map(r => [r.state, r.versions[0].label])).toEqual([
      ['failed', '6.9.4'],
      ['current', '6.9.3'],
    ]);
    expect(k.git?.commitUrl).toBe(`https://github.com/stefanprodan/podinfo/commit/${SHA1}`);
    expect(inventoryRefs(undefined)).toBeNull();
  });
});

const helmMeta = (version: number, status: string, extra: Record<string, string> = {}) => ({
  metadata: {
    name: `sh.helm.release.v1.web.v${version}`,
    namespace: 'shop',
    creationTimestamp: `2026-01-0${version}T00:00:00Z`,
    labels: { owner: 'helm', name: 'web', version: String(version), status, ...extra },
  },
  storage: 'Secret' as const,
});

describe('helm records', () => {
  it('groups records into releases and skips Flux-owned ones', () => {
    const rs = helmReleases(
      [
        helmMeta(1, 'superseded'),
        helmMeta(2, 'superseded'),
        helmMeta(3, 'failed'),
        helmMeta(4, 'deployed'),
      ],
      new Set()
    );
    expect(rs).toHaveLength(1);
    expect(rs[0].revisions.map(r => r.state)).toEqual([
      'current',
      'failed',
      'superseded',
      'superseded',
    ]);
    expect(rs[0].status).toBe('healthy');
    expect(rs[0].previous?.label).toBe('v2');
    expect(helmReleases([helmMeta(1, 'deployed')], new Set(['shop/web']))).toHaveLength(0);
    expect(
      helmReleases(
        [helmMeta(1, 'deployed', { 'helmcharts.helm.cattle.io/configHash': 'x' })],
        new Set()
      )[0].managedBy
    ).toBe('k3s HelmChart');
  });
  it('decodes a record and never keeps values or Secret contents', async () => {
    const release = {
      name: 'web',
      namespace: 'shop',
      version: 4,
      info: { status: 'deployed', last_deployed: '2026-01-04T00:00:00Z' },
      chart: {
        metadata: { name: 'web', version: '1.2.0', appVersion: '2.0.0' },
        values: { password: 'chart-default' },
      },
      config: { password: 'hunter2' },
      manifest:
        '---\napiVersion: v1\nkind: Secret\nmetadata:\n  name: web-creds\nstringData:\n  password: hunter2\n---\napiVersion: apps/v1\nkind: Deployment\nmetadata:\n  name: web\nspec:\n  replicas: 2\n',
    };
    const gz = new Blob([JSON.stringify(release)])
      .stream()
      .pipeThrough(new CompressionStream('gzip'));
    const bytes = new Uint8Array(await new Response(gz).arrayBuffer());
    const helmB64 = btoa(String.fromCharCode(...bytes));
    const rec = await decodeHelmRecord(btoa(helmB64), true);
    expect(rec.chart).toMatchObject({ name: 'web', version: '1.2.0', appVersion: '2.0.0' });
    expect(rec.objects.map(o => o.kind)).toEqual(['Secret', 'Deployment']);
    const text = JSON.stringify(rec);
    expect(text).not.toContain('hunter2');
    expect(text).not.toContain('chart-default');
    expect((rec.objects[0].obj.stringData as Record<string, string>).password).toBe(
      fingerprint('hunter2')
    );
  });
  it('compares rendered manifests per object', () => {
    const a = manifestObjects(
      'kind: Deployment\nmetadata: {name: web}\nspec: {replicas: 1}\n---\nkind: Service\nmetadata: {name: old}\n'
    );
    const b = manifestObjects(
      'kind: Deployment\nmetadata: {name: web}\nspec: {replicas: 3}\n---\nkind: ConfigMap\nmetadata: {name: new}\n'
    );
    expect(
      manifestChanges(a, b).map(c => [
        c.change,
        c.ref.kind,
        c.fields.map(f => `${f.path}:${f.from}->${f.to}`),
      ])
    ).toEqual([
      ['changed', 'Deployment', ['spec.replicas:1->3']],
      ['added', 'ConfigMap', []],
      ['removed', 'Service', []],
    ]);
  });
});

const deploy: Workload = {
  kind: 'Deployment',
  metadata: { name: 'web', namespace: 'shop', uid: 'd1' },
  spec: { replicas: 2, template: { spec: { containers: [{ name: 'web', image: 'nginx:1.27' }] } } },
  status: { replicas: 2, readyReplicas: 2, updatedReplicas: 2, availableReplicas: 2 },
};
const rs = (name: string, rev: number, image: string, env?: string): Workload => ({
  metadata: {
    name,
    namespace: 'shop',
    creationTimestamp: `2026-01-0${rev}T00:00:00Z`,
    annotations: {
      'deployment.kubernetes.io/revision': String(rev),
      'kubernetes.io/change-cause': `deploy ${image}`,
    },
    labels: { 'pod-template-hash': name },
    ownerReferences: [{ kind: 'Deployment', name: 'web', uid: 'd1', controller: true }],
  },
  spec: {
    replicas: rev === 2 ? 2 : 0,
    template: {
      metadata: { labels: { app: 'web', 'pod-template-hash': name } },
      spec: {
        containers: [{ name: 'web', image, env: env ? [{ name: 'MODE', value: env }] : undefined }],
      },
    },
  },
});

describe('workload revisions', () => {
  const r = workloadRelease({
    kind: 'Deployment',
    workload: deploy,
    replicaSets: [rs('web-a', 1, 'nginx:1.26'), rs('web-b', 2, 'nginx:1.27', 'fast')],
    revisions: [],
  });
  it('reads ReplicaSet revisions with change-cause and images', () => {
    expect(r.revisions.map(x => x.label)).toEqual(['rev 2', 'rev 1']);
    expect(r.current?.changeCause).toBe('deploy nginx:1.27');
    expect(r.status).toBe('healthy');
  });
  it('compares Pod templates exactly, ignoring rollout hashes', () => {
    const c = compare(r, r.previous!, r.current!, new Map());
    expect(c.images).toEqual([{ container: 'web', from: 'nginx:1.26', to: 'nginx:1.27' }]);
    expect(c.template?.map(f => f.path)).toEqual([
      'spec.containers[web].image',
      'spec.containers[web].env[MODE].name',
      'spec.containers[web].env[MODE].value',
    ]);
    expect(c.manifests).toBeNull();
    expect(c.unavailable.manifests).toContain('Pod template');
  });
  it('reports unknown history when ReplicaSets are not readable', () => {
    expect(
      workloadRelease({ kind: 'Deployment', workload: deploy, replicaSets: null, revisions: null })
        .historyNote
    ).toContain('cannot be listed');
  });
});

describe('release set', () => {
  it('links workloads to their parent release and counts', () => {
    const managed: Workload = {
      ...deploy,
      metadata: { ...deploy.metadata, name: 'guestbook-ui', uid: 'g1', namespace: 'shop' },
    };
    const set = buildReleases(
      snapshotOf({
        argoApplications: [guestbook],
        fluxHelmReleases: [],
        fluxKustomizations: [],
        secrets: [],
        configMaps: [],
        deployments: [deploy, managed],
        statefulSets: [],
        daemonSets: [],
        replicaSets: [],
        controllerRevisions: [],
      })
    );
    const ui = set.releases.find(x => x.name === 'guestbook-ui');
    expect(ui?.parent).toBe('argocd/argocd/guestbook');
    expect(ui?.managedBy).toBe('Argo CD');
    expect(set.unknownSources).toEqual([]);
    const st = stats(set.releases, Date.parse('2026-01-02T12:00:00Z'));
    expect(st.bySource.argocd).toBe(1);
    expect(st.changed24h).toBe(1);
    const tl = timeline(set.releases, 7 * 86_400_000, Date.parse('2026-01-02T12:00:00Z'));
    expect(tl[0].summary).toBe('commit 6865767 → commit f58c7ed');
  });
  it('marks unreadable sources as unknown', () => {
    expect(buildReleases(snapshotOf({})).unknownSources).toContain('Argo CD Applications');
  });
  it('diffs keyed lists without reporting reorders', () => {
    expect(
      diffObjects(
        {
          c: [
            { name: 'a', v: 1 },
            { name: 'b', v: 2 },
          ],
        },
        {
          c: [
            { name: 'b', v: 2 },
            { name: 'a', v: 1 },
          ],
        }
      )
    ).toEqual([]);
  });
});

describe('unified graph', () => {
  it('links managed objects to their Argo CD Application for impact analysis', () => {
    const ui: Workload = {
      ...deploy,
      metadata: { ...deploy.metadata, name: 'guestbook-ui', uid: 'g1' },
    };
    const g = buildGraph(
      snapshotOf({ argoApplications: [guestbook], deployments: [ui], replicaSets: [], pods: [] })
    );
    const app = 'Application/argocd/guestbook';
    expect(g.nodes.get(app)?.missing).toBe(false);
    expect(impactOf(g, app).ids).toContain('Deployment/shop/guestbook-ui');
  });
});
