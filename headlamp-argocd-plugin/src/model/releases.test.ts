import { afterEach, describe, expect, it } from 'vitest';
import { commitURL, compareURL } from './app';
import { httpsOf, parseGitHostRules, repoWebURL, setGitHostRules } from './git';
import {
  changeCompareURL,
  changedWithin,
  changeLabel,
  clientOf,
  fieldFrom,
  imageName,
  imageTag,
  mainContainer,
  mixedVersions,
  notesForVersion,
  parsePlaces,
  primaryIndex,
  releaseInfo,
  releaseNoteLinks,
  softwareOf,
  sourceVersion,
  workloadVersions,
} from './releases';
import { buildTree } from './tree';
import { ApplicationJson } from './types';

const A = 'a'.repeat(40);
const B = 'b'.repeat(40);
const C = 'c'.repeat(40);
const repo = 'https://github.com/org/shop.git';

describe('what a source deploys', () => {
  it('names charts, version tags, commits and branches', () => {
    expect(
      sourceVersion(
        { repoURL: 'https://charts.example', chart: 'web', targetRevision: '1.4.1' },
        undefined,
        0
      ).label
    ).toBe('chart 1.4.1');
    expect(sourceVersion({ repoURL: repo, targetRevision: 'v2.3.0' }, A, 0).label).toBe('v2.3.0');
    const c = sourceVersion({ repoURL: repo, targetRevision: 'main' }, A, 0);
    expect(c).toMatchObject({ kind: 'commit', value: A, label: 'commit aaaaaaa', from: 'main' });
    expect(sourceVersion({ repoURL: repo }, undefined, 0).label).toBe('branch HEAD');
  });

  it('takes the first source that is not a values-only ref source as the release', () => {
    expect(
      primaryIndex([
        { repoURL: 'x', ref: 'values' },
        { repoURL: repo, path: 'app' },
      ])
    ).toBe(1);
    expect(
      primaryIndex([
        { repoURL: repo, path: 'app' },
        { repoURL: 'x', ref: 'values' },
      ])
    ).toBe(0);
  });
});

const historyApp = (
  history: NonNullable<ApplicationJson['status']>['history']
): ApplicationJson => ({
  metadata: { name: 'shop', namespace: 'argocd' },
  spec: { source: { repoURL: repo, path: 'deploy', targetRevision: 'main' } },
  status: { sync: { revision: C }, history },
});
const src = { repoURL: repo, path: 'deploy', targetRevision: 'main' };

describe('releases from the deployment history', () => {
  it('treats repeated syncs of the same versions as one release, and finds what it replaced', () => {
    const r = releaseInfo(
      historyApp([
        {
          id: 1,
          revision: A,
          source: src,
          deployedAt: '2026-01-01T00:00:00Z',
          initiatedBy: { username: 'ops' },
        },
        {
          id: 2,
          revision: B,
          source: src,
          deployedAt: '2026-01-02T00:00:00Z',
          initiatedBy: { automated: true },
        },
        {
          id: 3,
          revision: B,
          source: src,
          deployedAt: '2026-01-03T00:00:00Z',
          initiatedBy: { username: 'ops' },
        },
      ])
    );
    expect(r.primary?.label).toBe('commit bbbbbbb');
    // The release went out with deployment 2 (auto-sync); 3 only re-applied it.
    expect(r.since).toBe('2026-01-02T00:00:00Z');
    expect(r.initiator).toBe('auto');
    expect(r.previous?.deployment.id).toBe(1);
    expect(changeLabel(r.previous?.changes[0].from, 0)).toBe('commit aaaaaaa');
    expect(changeCompareURL(r.previous!.changes[0])).toBe(
      `https://github.com/org/shop/compare/${A}...${B}`
    );
    expect(r.history.map(h => `${h.id}:${h.changes.length}`)).toEqual(['3:0', '2:1', '1:1']);
  });

  it('uses the sync status when Argo CD recorded no deployment', () => {
    const r = releaseInfo(historyApp([]));
    expect(r.primary?.label).toBe('commit ccccccc');
    expect(r.since).toBeUndefined();
    expect(r.previous).toBeUndefined();
  });

  it('names the other source when only the values source changed', () => {
    const sources = [
      { repoURL: repo, path: 'deploy', targetRevision: 'main' },
      { repoURL: 'https://github.com/org/values.git', targetRevision: 'main', ref: 'values' },
    ];
    const r = releaseInfo({
      metadata: { name: 'shop', namespace: 'argocd' },
      spec: { sources },
      status: {
        history: [
          { id: 1, revisions: [A, B], sources, deployedAt: '2026-01-01T00:00:00Z' },
          { id: 2, revisions: [A, C], sources, deployedAt: '2026-01-02T00:00:00Z' },
        ],
      },
    });
    expect(r.previous?.changes).toHaveLength(1);
    expect(changeLabel(r.previous?.changes[0].from, 0)).toBe('values commit bbbbbbb');
  });

  it('tells changes in a time window', () => {
    const now = Date.parse('2026-01-02T00:00:00Z');
    expect(changedWithin('2026-01-01T12:00:00Z', 24 * 3600e3, now)).toBe(true);
    expect(changedWithin('2025-12-30T00:00:00Z', 24 * 3600e3, now)).toBe(false);
    expect(changedWithin(undefined, 1, now)).toBe(false);
  });
});

describe('links', () => {
  it('builds commit and compare links for the common hosts, Gerrit included', () => {
    expect(compareURL('git@gitlab.com:o/r.git', A, B)).toBe(
      `https://gitlab.com/o/r/-/compare/${A}...${B}`
    );
    expect(compareURL('https://example.com/o/r', A, B)).toBeUndefined();
    expect(compareURL(repo, A, A)).toBeUndefined();
    expect(commitURL('https://gerrit.example.com/a/team/app', A)).toBe(
      `https://gerrit.example.com/plugins/gitiles/team/app/+/${A}`
    );
    expect(compareURL('https://git.example.com/gerrit/a/team/app', A, B)).toBe(
      `https://git.example.com/gerrit/plugins/gitiles/team/app/+log/${A}..${B}`
    );
  });

  it('reads release-notes links from Info entries and link annotations', () => {
    const app: ApplicationJson = {
      metadata: {
        name: 'shop',
        annotations: {
          'link.argocd.argoproj.io/Release notes': 'https://notes.example/shop/1.4.1',
          'link.argocd.argoproj.io/Dashboard': 'https://grafana.example/d/1',
        },
      },
      spec: {
        info: [
          { name: 'Changelog', value: 'https://git.example/shop/CHANGELOG.md' },
          { name: 'Owner', value: 'team-a' },
          { name: 'Release notes', value: 'not a link' },
        ],
      },
    };
    expect(releaseNoteLinks(app).map(l => l.title)).toEqual(['Changelog', 'Release notes']);
  });

  it('derives the notes link of another version only when the link names the version', () => {
    const link = { title: 'notes', url: 'https://notes.example/shop/1.4.1' };
    const v = (value: string) => ({ index: 0, kind: 'chart' as const, value, label: value });
    expect(notesForVersion(link, v('1.4.1'), v('1.4.0'))).toBe('https://notes.example/shop/1.4.0');
    expect(
      notesForVersion({ ...link, url: 'https://notes.example/shop' }, v('1.4.1'), v('1.4.0'))
    ).toBeUndefined();
  });
});

describe('software and client', () => {
  const app: ApplicationJson = {
    metadata: { name: 'shop-team-a', labels: { client: 'team-a' }, annotations: { owner: 'ops' } },
    spec: {
      source: {
        repoURL: 'https://github.com/org/shop-chart.git',
        path: 'chart',
        helm: {
          values: 'global:\n  tenant: team-b\n',
          parameters: [{ name: 'image.tag', value: '2.0' }],
        },
      },
    },
  };

  it('reads labels, annotations, inline values and parameters', () => {
    expect(fieldFrom(app, ['label:client'])).toBe('team-a');
    expect(fieldFrom(app, ['annotation:owner'])).toBe('ops');
    expect(fieldFrom(app, ['values:global.tenant'])).toBe('team-b');
    expect(fieldFrom(app, ['values:image.tag'])).toBe('2.0');
    expect(fieldFrom(app, ['label:missing', 'client'])).toBe('team-a');
    expect(clientOf(app)).toBe('team-a');
  });

  it('falls back to the chart name, then the repository name', () => {
    expect(softwareOf(app)).toBe('shop-chart');
    expect(
      softwareOf({ ...app, spec: { source: { repoURL: 'https://charts.example', chart: 'web' } } })
    ).toBe('web');
    expect(parsePlaces(' label:a, values:b \n', ['x'])).toEqual(['label:a', 'values:b']);
    expect(parsePlaces('', ['x'])).toEqual(['x']);
  });
});

describe('containers and versions', () => {
  it('reads tags and names of images', () => {
    expect(imageTag('registry.example/team/web:1.2.3')).toBe('1.2.3');
    expect(imageTag('registry.example:5000/web')).toBe('latest');
    expect(imageTag(`web@sha256:${'d'.repeat(64)}`)).toBe('dddddddddddd');
    expect(imageName('registry.example:5000/team/web:1.2')).toBe('web');
    expect(imageName('registry.example/team/nginx/1.27.0:3')).toBe('nginx/1.27.0');
  });

  const app: ApplicationJson = {
    metadata: { name: 'cache-team-b', namespace: 'argocd' },
    status: {
      resources: [
        { kind: 'Deployment', group: 'apps', name: 'cache-team-b-server', namespace: 'ns' },
        { kind: 'StatefulSet', group: 'apps', name: 'cache-team-b-store', namespace: 'ns' },
        { kind: 'Deployment', group: 'apps', name: 'metrics', namespace: 'ns' },
      ],
    },
  };
  const tpl = (containers: object[], init: object[] = [], annotations?: object) => ({
    template: { metadata: { annotations }, spec: { containers, initContainers: init } },
  });
  const pod = (
    name: string,
    owner: string,
    ownerKind: string,
    containers: object[],
    ready: boolean[],
    phase = 'Running'
  ) => ({
    metadata: { name, namespace: 'ns', ownerReferences: [{ kind: ownerKind, name: owner }] },
    spec: { containers },
    status: {
      phase,
      containerStatuses: (containers as Array<{ name: string }>).map((c, i) => ({
        name: c.name,
        ready: ready[i],
      })),
    },
  });
  const live = {
    objects: [
      {
        kind: 'Deployment',
        metadata: { name: 'cache-team-b-server', namespace: 'ns' },
        spec: tpl(
          [
            { name: 'server', image: 'r/cache:2.3.0' },
            { name: 'exporter', image: 'r/exporter:0.7.1' },
          ],
          [
            { name: 'config-init', image: 'r/init:1.0' },
            { name: 'proxy', image: 'r/proxy:3', restartPolicy: 'Always' },
          ]
        ),
      },
      {
        kind: 'StatefulSet',
        metadata: { name: 'cache-team-b-store', namespace: 'ns' },
        spec: tpl(
          [
            { name: 'backup', image: 'r/backup:1.5' },
            { name: 'store', image: 'r/store:7.2' },
          ],
          [],
          {
            'kubectl.kubernetes.io/default-container': 'store',
          }
        ),
      },
      {
        kind: 'Deployment',
        metadata: { name: 'metrics', namespace: 'ns' },
        spec: tpl([{ name: 'agent', image: 'r/agent:5' }]),
      },
    ],
    jobs: [],
    replicaSets: [
      {
        metadata: {
          name: 'cache-team-b-server-new',
          namespace: 'ns',
          ownerReferences: [{ kind: 'Deployment', name: 'cache-team-b-server' }],
        },
      },
      {
        metadata: {
          name: 'cache-team-b-server-old',
          namespace: 'ns',
          ownerReferences: [{ kind: 'Deployment', name: 'cache-team-b-server' }],
        },
      },
    ],
    pods: [
      pod(
        'cache-team-b-server-new-1',
        'cache-team-b-server-new',
        'ReplicaSet',
        [
          { name: 'server', image: 'r/cache:2.3.0' },
          { name: 'exporter', image: 'r/exporter:0.7.1' },
        ],
        [false, true]
      ),
      pod(
        'cache-team-b-server-old-1',
        'cache-team-b-server-old',
        'ReplicaSet',
        [
          { name: 'server', image: 'r/cache:2.2.9' },
          { name: 'exporter', image: 'r/exporter:0.7.1' },
        ],
        [true, true]
      ),
      pod(
        'cache-team-b-server-old-2',
        'cache-team-b-server-old',
        'ReplicaSet',
        [{ name: 'server', image: 'r/cache:2.2.8' }],
        [false],
        'Succeeded'
      ),
      pod(
        'cache-team-b-store-0',
        'cache-team-b-store',
        'StatefulSet',
        [
          { name: 'backup', image: 'r/backup:1.5' },
          { name: 'store', image: 'r/store:7.2' },
        ],
        [true, true]
      ),
    ],
  };
  const tree = buildTree(app, live as never);
  const ws = workloadVersions(tree);

  it('gives each workload its containers with roles', () => {
    const server = ws.find(w => w.name === 'cache-team-b-server')!;
    expect(server.containers.map(c => `${c.name}:${c.role}`)).toEqual([
      'server:main',
      'exporter:sidecar',
      'config-init:init',
      'proxy:sidecar',
    ]);
    // The pinned default container wins over the first one.
    const store = ws.find(w => w.name === 'cache-team-b-store')!;
    expect(store.containers.find(c => c.role === 'main')?.name).toBe('store');
  });

  it('counts the pods running each tag, newest asked-for tag first, finished pods left out', () => {
    const server = ws.find(w => w.name === 'cache-team-b-server')!;
    expect(server.pods).toBe(2);
    expect(server.containers[0].running.map(t => `${t.tag}:${t.pods}/${t.ready}`)).toEqual([
      '2.3.0:1/0',
      '2.2.9:1/1',
    ]);
    expect(mixedVersions(ws).map(m => m.container.name)).toEqual(['server']);
  });

  it('does not let workload names that all start with the app name decide', () => {
    const w = (name: string, c: string, image: string) => ({
      id: name,
      kind: 'Deployment',
      name,
      pods: 1,
      containers: [{ name: c, role: 'main' as const, image, tag: '1', running: [] }],
    });
    const list = [
      w('shop-a-haproxy-deployment', 'haproxy', 'r/haproxy-ingress:2.0.3'),
      w('shop-a-proxy-deployment', 'nginx', 'r/nginx/1.27.0:3'),
      w('shop-a-worker-deployment', 'shop-worker', 'r/shop-worker-base:1.32.0'),
    ];
    expect(mainContainer('shop-a', 'shop', list)?.container.name).toBe('shop-worker');
    // Nothing matches: the first workload.
    expect(mainContainer('other', undefined, list)?.container.name).toBe('haproxy');
  });

  it('picks the main container whose names share most with the application', () => {
    expect(mainContainer('cache-team-b', 'cache', ws)?.container.name).toBe('server');
    expect(mainContainer('metrics', undefined, ws)?.container.name).toBe('agent');
  });
});

describe('links for every Git product', () => {
  const sha1 = '1'.repeat(40);
  const sha2 = '2'.repeat(40);
  const cases: Array<[string, string, string]> = [
    [
      'https://github.com/o/r.git',
      'https://github.com/o/r/commit/S1',
      'https://github.com/o/r/compare/S1...S2',
    ],
    [
      'git@github.example.com:o/r.git',
      'https://github.example.com/o/r/commit/S1',
      'https://github.example.com/o/r/compare/S1...S2',
    ],
    [
      'https://gitlab.example.com/g/sub/r.git',
      'https://gitlab.example.com/g/sub/r/-/commit/S1',
      'https://gitlab.example.com/g/sub/r/-/compare/S1...S2',
    ],
    [
      'git@bitbucket.org:o/r.git',
      'https://bitbucket.org/o/r/commits/S1',
      'https://bitbucket.org/o/r/branches/compare/S2%0DS1',
    ],
    [
      'https://code.example.com/scm/proj/r.git',
      'https://code.example.com/projects/PROJ/repos/r/commits/S1',
      'https://code.example.com/projects/PROJ/repos/r/compare/commits?sourceBranch=S2&targetBranch=S1',
    ],
    [
      'https://user@dev.azure.com/org/p/_git/r',
      'https://dev.azure.com/org/p/_git/r/commit/S1',
      'https://dev.azure.com/org/p/_git/r/branchCompare?baseVersion=GCS1&targetVersion=GCS2',
    ],
    [
      'git@ssh.dev.azure.com:v3/org/p/r',
      'https://dev.azure.com/org/p/_git/r/commit/S1',
      'https://dev.azure.com/org/p/_git/r/branchCompare?baseVersion=GCS1&targetVersion=GCS2',
    ],
    [
      'https://codeberg.org/o/r.git',
      'https://codeberg.org/o/r/commit/S1',
      'https://codeberg.org/o/r/compare/S1...S2',
    ],
    [
      'https://gerrit.example.com/a/team/app',
      'https://gerrit.example.com/plugins/gitiles/team/app/+/S1',
      'https://gerrit.example.com/plugins/gitiles/team/app/+log/S1..S2',
    ],
    [
      'ssh://me@gerrit.example.com:29418/team/app',
      'https://gerrit.example.com/plugins/gitiles/team/app/+/S1',
      'https://gerrit.example.com/plugins/gitiles/team/app/+log/S1..S2',
    ],
    [
      'https://git.sr.ht/~me/r',
      'https://git.sr.ht/~me/r/commit/S1',
      'https://git.sr.ht/~me/r/log/S2?from=S1',
    ],
  ];
  const sub = (s: string) => s.replace(/S1/g, sha1).replace(/S2/g, sha2);
  afterEach(() => setGitHostRules(''));

  it.each(cases)('%s', (repoURL, commit, compare) => {
    expect(commitURL(repoURL, sha1)).toBe(sub(commit));
    expect(compareURL(repoURL, sha1, sha2)).toBe(sub(compare));
  });

  it('gives no link for a host it cannot recognise, until a setting names its product', () => {
    expect(commitURL('https://git.example.com/team/app.git', sha1)).toBeUndefined();
    expect(setGitHostRules('git.example.com = gitlab\n# comment\n')).toEqual([]);
    expect(commitURL('https://git.example.com/team/app.git', sha1)).toBe(
      `https://git.example.com/team/app/-/commit/${sha1}`
    );
  });

  it('takes link templates for any other product, the longest prefix first', () => {
    setGitHostRules(
      'git.example.com = gitea\ngit.example.com/cgit = {web}/commit/?id={sha} ; {web}/diff/?id={to}&id2={from}'
    );
    expect(commitURL('https://git.example.com/cgit/app', sha1)).toBe(
      `https://git.example.com/cgit/app/commit/?id=${sha1}`
    );
    expect(compareURL('https://git.example.com/other/app', sha1, sha2)).toBe(
      `https://git.example.com/other/app/compare/${sha1}...${sha2}`
    );
    expect(httpsOf('ssh://git@git.example.com:2222/team/app.git')).toBe(
      'https://git.example.com/team/app'
    );
    expect(repoWebURL('https://gerrit.example.com/a/team/app')).toBe(
      'https://gerrit.example.com/plugins/gitiles/team/app'
    );
  });

  it('reports lines it cannot read', () => {
    expect(parseGitHostRules('git.example.com = svn\nbroken').errors).toHaveLength(2);
  });
});
