/**
 * Releases of Argo CD applications: what each application deploys (chart version, Git tag or
 * commit), what that replaced, when and how it went out, which containers run which image tags
 * (and whether a rollout left two versions running), and the release-notes and compare links.
 * Pure: no Headlamp imports.
 */
import yaml from 'js-yaml';
import { commitURL, compareURL, shortRevision, sourcesOf } from './app';
import { podSpecOf } from './destination';
import { repoName } from './display';
import { below } from './lanes';
import { Tree, TreeNode } from './tree';
import { ApplicationJson, AppSource, HistoryEntry, KubeJson, PodJson } from './types';

// ----- What a source deploys -----

export type VersionKind = 'chart' | 'tag' | 'commit' | 'branch';

export interface SourceVersion {
  /** Position of the source in the application's sources. */
  index: number;
  repoURL?: string;
  kind: VersionKind;
  /** Chart version, tag, full commit or branch name. */
  value: string;
  /** "chart 1.4.1", "v2.3.0", "commit 44fed23", "branch main". */
  label: string;
  /** The branch or range the commit came from ("main"), for commits. */
  from?: string;
}

const VERSION_TAG = /^v?\d+(\.\d+){1,3}([-+][\w.-]+)?$/;

/** A source that only provides values to the others (multi-source `ref`), not a release. */
export const refOnly = (s: AppSource) => !!s.ref && !s.path && !s.chart;

/** The source that is "the" release: the first one that is not a values-only `ref` source. */
export function primaryIndex(sources: AppSource[]): number {
  const i = sources.findIndex(s => !refOnly(s));
  return i < 0 ? 0 : i;
}

export function sourceVersion(
  s: AppSource,
  revision: string | undefined,
  index: number
): SourceVersion {
  const target = s.targetRevision || '';
  if (s.chart) {
    const v = target || revision || '?';
    return { index, repoURL: s.repoURL, kind: 'chart', value: v, label: `chart ${v}` };
  }
  if (VERSION_TAG.test(target)) {
    return { index, repoURL: s.repoURL, kind: 'tag', value: target, label: target };
  }
  if (revision) {
    return {
      index,
      repoURL: s.repoURL,
      kind: 'commit',
      value: revision,
      label: `commit ${shortRevision(revision)}`,
      from: target || 'HEAD',
    };
  }
  const b = target || 'HEAD';
  return { index, repoURL: s.repoURL, kind: 'branch', value: b, label: `branch ${b}` };
}

const versionsKey = (vs: SourceVersion[]) => vs.map(v => `${v.kind}:${v.value}`).join('|');

// ----- Deployment history -----

export interface Deployment {
  id: number;
  deployedAt?: string;
  versions: SourceVersion[];
  key: string;
  initiator: 'auto' | 'manual' | 'unknown';
  username?: string;
}

function deploymentOf(h: HistoryEntry): Deployment {
  const sources = h.sources?.length ? h.sources : h.source ? [h.source] : [];
  const revs = h.revisions?.length ? h.revisions : [h.revision];
  const versions = sources.map((s, i) => sourceVersion(s, revs[i], i));
  return {
    id: h.id,
    deployedAt: h.deployedAt,
    versions,
    key: versionsKey(versions),
    initiator: h.initiatedBy?.automated ? 'auto' : h.initiatedBy?.username ? 'manual' : 'unknown',
    username: h.initiatedBy?.username,
  };
}

/** The application's deployments, newest first (Argo CD keeps the last ten by default). */
export function deployments(app: ApplicationJson): Deployment[] {
  return [...(app.status?.history || [])].reverse().map(deploymentOf);
}

/** What changed from one deployment to the next: the sources whose version differs. */
export interface Change {
  from?: SourceVersion;
  to: SourceVersion;
}

export function changes(newer: SourceVersion[], older: SourceVersion[] | undefined): Change[] {
  if (!older) return newer.map(to => ({ to }));
  return newer
    .map((to, i) => ({ to, from: older[i] }))
    .filter(c => !c.from || c.from.kind !== c.to.kind || c.from.value !== c.to.value);
}

export interface ReleaseInfo {
  /** Every source's version as deployed now (last deployment, else the sync status). */
  current: SourceVersion[];
  primary?: SourceVersion;
  /** When the current versions first went out (repeated syncs of the same versions are one). */
  since?: string;
  initiator: Deployment['initiator'];
  username?: string;
  /** The deployment the current one replaced, and what changed between them. */
  previous?: { deployment: Deployment; changes: Change[] };
  history: Array<Deployment & { changes: Change[] }>;
}

export function releaseInfo(app: ApplicationJson): ReleaseInfo {
  const sources = sourcesOf(app.spec);
  const p = primaryIndex(sources);
  const history = deployments(app);
  const synced = app.status?.sync?.revisions?.length
    ? app.status.sync.revisions
    : [app.status?.sync?.revision];
  const current = history[0]?.versions.length
    ? history[0].versions
    : sources.map((s, i) => sourceVersion(s, synced[i], i));
  // The run of newest deployments with the current versions is one release.
  const key = versionsKey(current);
  let run = 0;
  while (run < history.length && history[run].key === key) run++;
  const first = history[run - 1];
  const before = history[run];
  return {
    current,
    primary: current[p] || current[0],
    since: first?.deployedAt,
    initiator: first?.initiator || 'unknown',
    username: first?.username,
    previous: before
      ? { deployment: before, changes: changes(current, before.versions) }
      : undefined,
    history: history.map((d, i) => ({
      ...d,
      changes: changes(d.versions, history[i + 1]?.versions),
    })),
  };
}

/** "chart 1.4.0", or "config commit 1a2b3c4" when the change is in another source than the main one. */
export function changeLabel(c: SourceVersion | undefined, primary: number): string {
  if (!c) return '—';
  return c.index === primary ? c.label : `${repoName(c.repoURL)} ${c.label}`;
}

/** Browser link to the commits between two versions of a Git source, when the host is known. */
export function changeCompareURL(c: Change): string | undefined {
  if (!c.from || c.to.kind === 'chart' || c.from.kind === 'chart') return undefined;
  return compareURL(c.to.repoURL, c.from.value, c.to.value);
}

export function versionURL(v: SourceVersion): string | undefined {
  return v.kind === 'commit' ? commitURL(v.repoURL, v.value) : undefined;
}

// ----- Release notes -----

export interface NoteLink {
  title: string;
  url: string;
}

const NOTES = /release|notes|changelog|changes|what'?s.?new/i;
const LINK_PREFIX = 'link.argocd.argoproj.io/';

/**
 * Release-notes links set on the Application, where Argo CD's own UI shows them too: an "Info"
 * entry, or an external-link annotation (`link.argocd.argoproj.io/<title>`), whose name mentions
 * release notes or a changelog.
 */
export function releaseNoteLinks(app: ApplicationJson): NoteLink[] {
  const out: NoteLink[] = [];
  const ok = (url?: string) => !!url && /^https?:\/\/\S+$/.test(url.trim());
  for (const i of app.spec?.info || []) {
    if (i.name && NOTES.test(i.name) && ok(i.value))
      out.push({ title: i.name, url: i.value!.trim() });
  }
  for (const [k, v] of Object.entries(app.metadata.annotations || {})) {
    if (!k.startsWith(LINK_PREFIX)) continue;
    const title = k.slice(LINK_PREFIX.length);
    if (NOTES.test(title) && ok(v)) out.push({ title, url: v.trim() });
  }
  return out;
}

/**
 * The notes link for another version: when the link names the current version (".../1.4.1"),
 * the same link with the other version in its place; otherwise undefined.
 */
export function notesForVersion(
  link: NoteLink,
  current: SourceVersion | undefined,
  other: SourceVersion | undefined
): string | undefined {
  if (!current || !other || current.kind === 'commit' || other.kind === 'commit') return undefined;
  const v = current.value;
  if (v.length < 3 || link.url.split(v).length !== 2) return undefined;
  return link.url.replace(v, other.value);
}

// ----- Containers and the versions running -----

export type ContainerRole = 'main' | 'sidecar' | 'init' | 'job';

export interface TagCount {
  tag: string;
  image: string;
  pods: number;
  ready: number;
}

export interface ContainerVersion {
  name: string;
  role: ContainerRole;
  /** Image the workload asks for now. */
  image: string;
  tag: string;
  /** What the pods actually run, newest tag (the one asked for) first. */
  running: TagCount[];
}

export interface WorkloadVersions {
  id: string;
  kind: string;
  name: string;
  pods: number;
  containers: ContainerVersion[];
}

const LONG_RUNNING = ['Deployment', 'StatefulSet', 'DaemonSet', 'Rollout'];
const BATCH = ['CronJob', 'Job'];
const DEFAULT_CONTAINER = 'kubectl.kubernetes.io/default-container';

/** "registry/a/web:1.2@sha256:…" → "1.2"; no tag → "latest"; digest only → its first 12. */
export function imageTag(image: string): string {
  const [ref, digest] = image.split('@');
  const last = ref.split('/').pop() || ref;
  const i = last.indexOf(':');
  if (i >= 0) return last.slice(i + 1);
  return digest ? digest.replace(/^sha256:/, '').slice(0, 12) : 'latest';
}

/**
 * "registry/a/web:1.2" → "web"; the parent is kept when the last part is itself a version
 * ("registry/nginx/1.30.3:1" → "nginx/1.30.3").
 */
export function imageName(image: string): string {
  const parts = image.split('@')[0].split('/');
  const last = (parts.pop() || image).split(':')[0];
  return /^\d/.test(last) && parts.length ? `${parts.pop()}/${last}` : last;
}

interface SpecContainer {
  name: string;
  image?: string;
  restartPolicy?: string;
}
interface TemplateSpec {
  containers?: SpecContainer[];
  initContainers?: SpecContainer[];
}

function templateOf(obj: KubeJson | undefined): {
  spec?: TemplateSpec;
  annotations: Record<string, string>;
} {
  if (!obj) return { annotations: {} };
  const spec = (obj as { spec?: Record<string, unknown> }).spec as
    | {
        template?: { metadata?: { annotations?: Record<string, string> } };
        jobTemplate?: {
          spec?: { template?: { metadata?: { annotations?: Record<string, string> } } };
        };
      }
    | undefined;
  const meta = spec?.template?.metadata || spec?.jobTemplate?.spec?.template?.metadata;
  return { spec: podSpecOf(obj) as TemplateSpec | undefined, annotations: meta?.annotations || {} };
}

const tokens = (s: string) =>
  new Set(
    s
      .toLowerCase()
      .split(/[^a-z0-9]+/)
      .filter(t => t.length >= 3)
  );

/** The container of a pod template that stands for the workload. */
function workloadMain(
  workload: string,
  containers: SpecContainer[],
  annotations: Record<string, string>
): string | undefined {
  const pinned = annotations[DEFAULT_CONTAINER];
  if (pinned && containers.some(c => c.name === pinned)) return pinned;
  const w = workload.toLowerCase();
  const named = containers
    .filter(c => c.name.length >= 3 && w.includes(c.name.toLowerCase()))
    .sort((a, b) => b.name.length - a.name.length)[0];
  return (named || containers[0])?.name;
}

const live = (p: PodJson) => !['Succeeded', 'Failed'].includes(p.status?.phase || '');

/**
 * Per workload of the application (Deployments, StatefulSets, DaemonSets, Rollouts, CronJobs,
 * Jobs), its containers with the image asked for and the tags its pods run, read from the pods
 * so that a rollout in progress shows both versions.
 */
export function workloadVersions(tree: Tree): WorkloadVersions[] {
  const root = tree.nodes.get(tree.root)!;
  const out: WorkloadVersions[] = [];
  for (const id of root.children) {
    const n = tree.nodes.get(id)!;
    if (![...LONG_RUNNING, ...BATCH].includes(n.kind)) continue;
    const { spec, annotations } = templateOf(n.live);
    const pods = below(tree, id)
      .map(c => tree.nodes.get(c)!)
      .filter((c): c is TreeNode & { pod: PodJson } => c.kind === 'Pod' && !!c.pod)
      .map(c => c.pod);
    const batch = BATCH.includes(n.kind);
    const current = batch ? pods : pods.filter(live);
    const main = workloadMain(n.name, spec?.containers || [], annotations);
    const containers: ContainerVersion[] = [];
    const add = (c: SpecContainer, role: ContainerRole, init: boolean) => {
      const counts = new Map<string, TagCount>();
      for (const p of current) {
        const list = ((init
          ? (p.spec as { initContainers?: SpecContainer[] } | undefined)?.initContainers
          : p.spec?.containers) || []) as SpecContainer[];
        const image = list.find(x => x.name === c.name)?.image;
        if (!image) continue;
        const tag = imageTag(image);
        const statuses = init
          ? (p.status as { initContainerStatuses?: Array<{ name?: string; ready?: boolean }> })
              ?.initContainerStatuses
          : p.status?.containerStatuses;
        const ready = !!statuses?.find(s => s.name === c.name)?.ready;
        const got = counts.get(tag) || { tag, image, pods: 0, ready: 0 };
        got.pods++;
        if (ready) got.ready++;
        counts.set(tag, got);
      }
      const image = c.image || '';
      const tag = image ? imageTag(image) : '?';
      const running = [...counts.values()].sort(
        (a, b) => Number(b.tag === tag) - Number(a.tag === tag) || b.pods - a.pods
      );
      containers.push({ name: c.name, role, image, tag, running });
    };
    for (const c of spec?.containers || [])
      add(c, batch ? 'job' : c.name === main ? 'main' : 'sidecar', false);
    for (const c of spec?.initContainers || [])
      add(c, c.restartPolicy === 'Always' ? 'sidecar' : 'init', true);
    out.push({ id, kind: n.kind, name: n.name, pods: current.length, containers });
  }
  return out;
}

export interface MainContainer {
  workload: WorkloadVersions;
  container: ContainerVersion;
}

/**
 * The application's main container: among the long-running workloads' main containers, the one
 * whose container or image name shares the most words with the application (or its software
 * name), then whose workload name does, counting only the words that tell the workloads apart
 * (they often all start with the application's name); ties go to the first workload. Batch
 * workloads only when there is nothing else.
 */
export function mainContainer(
  appName: string,
  software: string | undefined,
  workloads: WorkloadVersions[]
): MainContainer | undefined {
  const want = new Set([...tokens(appName), ...tokens(software || '')]);
  const names = workloads.map(w => tokens(w.name));
  const shared = new Set(
    names.length > 1 ? [...names[0]].filter(t => names.every(n => n.has(t))) : []
  );
  const score = (w: WorkloadVersions, c: ContainerVersion) => {
    let s = 0;
    for (const t of new Set([...tokens(c.name), ...tokens(imageName(c.image))]))
      if (want.has(t)) s += 2;
    for (const t of tokens(w.name)) if (!shared.has(t) && want.has(t)) s += 1;
    return s;
  };
  const candidates = workloads.flatMap(w =>
    w.containers.filter(c => c.role === 'main').map(c => ({ workload: w, container: c }))
  );
  const batch = workloads.flatMap(w =>
    w.containers.filter(c => c.role === 'job').map(c => ({ workload: w, container: c }))
  );
  const pool = candidates.length ? candidates : batch;
  let best: MainContainer | undefined;
  let bestScore = -1;
  for (const m of pool) {
    const s = score(m.workload, m.container);
    if (s > bestScore) {
      best = m;
      bestScore = s;
    }
  }
  return best;
}

/** Containers whose pods run more than one tag (a rollout not finished, or stuck). */
export function mixedVersions(workloads: WorkloadVersions[]): MainContainer[] {
  return workloads.flatMap(w =>
    w.containers
      .filter(c => c.role !== 'job' && c.running.length > 1)
      .map(c => ({ workload: w, container: c }))
  );
}

/** Every container of the application, init containers included. */
export const containerCount = (workloads: WorkloadVersions[]) =>
  workloads.reduce((n, w) => n + w.containers.length, 0);

// ----- Software and client of an application -----

const VALUES_CACHE = new WeakMap<ApplicationJson, Record<string, unknown> | null>();

/** The primary source's inline Helm values (object, else parsed YAML), merged with parameters. */
function helmValues(app: ApplicationJson): Record<string, unknown> | null {
  if (VALUES_CACHE.has(app)) return VALUES_CACHE.get(app)!;
  const sources = sourcesOf(app.spec);
  const helm = sources[primaryIndex(sources)]?.helm;
  let values: Record<string, unknown> | null = null;
  if (helm?.valuesObject) values = helm.valuesObject;
  else if (helm?.values) {
    try {
      const v = yaml.load(helm.values);
      values = v && typeof v === 'object' ? (v as Record<string, unknown>) : null;
    } catch {
      values = null;
    }
  }
  if (helm?.parameters?.length) {
    values = { ...(values || {}) };
    for (const p of helm.parameters) values[p.name] = p.value;
  }
  VALUES_CACHE.set(app, values);
  return values;
}

function valueAt(values: Record<string, unknown> | null, path: string): string | undefined {
  if (!values) return undefined;
  if (typeof values[path] === 'string') return values[path] as string; // a --set style parameter
  let cur: unknown = values;
  for (const part of path.split('.')) {
    if (!cur || typeof cur !== 'object') return undefined;
    cur = (cur as Record<string, unknown>)[part];
  }
  return typeof cur === 'string' || typeof cur === 'number' ? String(cur) : undefined;
}

/**
 * The first non-empty of the given places: `label:<key>`, `annotation:<key>`, `values:<path>`
 * (inline Helm values or parameters of the main source), or a bare label key.
 */
export function fieldFrom(app: ApplicationJson, places: string[]): string | undefined {
  for (const raw of places) {
    const place = raw.trim();
    if (!place) continue;
    const [kind, ...rest] = place.split(':');
    const key = rest.join(':');
    let v: string | undefined;
    if (kind === 'annotation') v = app.metadata.annotations?.[key];
    else if (kind === 'values') v = valueAt(helmValues(app), key);
    else if (kind === 'label') v = app.metadata.labels?.[key];
    else v = app.metadata.labels?.[place];
    if (v && v.trim()) return v.trim();
  }
  return undefined;
}

export const DEFAULT_SOFTWARE_FROM = [
  'label:app.kubernetes.io/part-of',
  'label:app.kubernetes.io/name',
];
export const DEFAULT_CLIENT_FROM = ['label:client', 'label:tenant', 'label:customer'];

/** Software name: the configured places, else the chart name, else the repository's name. */
export function softwareOf(app: ApplicationJson, places = DEFAULT_SOFTWARE_FROM): string {
  const v = fieldFrom(app, places);
  if (v) return v;
  const sources = sourcesOf(app.spec);
  const s = sources[primaryIndex(sources)];
  if (s?.chart) return s.chart;
  return s?.repoURL ? repoName(s.repoURL) : 'unknown';
}

export const clientOf = (app: ApplicationJson, places = DEFAULT_CLIENT_FROM) =>
  fieldFrom(app, places);

/** Places as typed in the settings ("label:client, values:global.tenant"). */
export const parsePlaces = (text: string | undefined, fallback: string[]) => {
  const list = (text || '')
    .split(/[,\n]/)
    .map(s => s.trim())
    .filter(Boolean);
  return list.length ? list : fallback;
};

/** Deployed within the window ending now. */
export function changedWithin(since: string | undefined, ms: number, now = Date.now()): boolean {
  const t = since ? Date.parse(since) : NaN;
  return !Number.isNaN(t) && now - t <= ms;
}
