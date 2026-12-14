/**
 * Suggestions for the New application form, built only from objects the user can already read
 * (AppProjects, Applications, ApplicationSets, Headlamp's clusters), and the project rules Argo CD
 * applies to them: sourceRepos and destinations, with "*" wildcards and "!" negations.
 * Pure: no Headlamp imports.
 */
import { IN_CLUSTER, sourcesOf } from './app';
import { ApplicationJson, ApplicationSetJson, AppProjectJson } from './types';

/**
 * Glob as Argo CD uses it for repos, servers and namespaces: "*" any text, "?" one character.
 * With a separator (repositories use "/"), "*" and "?" stop at it and "**" crosses it.
 */
export function globMatch(pattern: string, value: string, separator?: string): boolean {
  if (pattern === '*') return true;
  const any = separator ? `[^${separator}]` : '.';
  const re = pattern
    .replace(/[.+^${}()|[\]\\]/g, '\\$&')
    .replace(/\*\*/g, '\u0000')
    .replace(/\*/g, `${any}*`)
    .replace(/\?/g, any)
    .replace(/\u0000/g, '.*');
  return new RegExp(`^${re}$`).test(value);
}

/**
 * Whether a list of patterns allows a value: at least one plain pattern matches and no "!"
 * pattern does (negations win, as in Argo CD).
 */
export function allowedBy(patterns: string[] | undefined, value: string): boolean {
  const list = patterns || [];
  if (list.some(p => p.startsWith('!') && globMatch(p.slice(1), value))) return false;
  return list.some(p => !p.startsWith('!') && globMatch(p, value));
}

const normRepo = (u: string) =>
  u
    .trim()
    .toLowerCase()
    .replace(/\/+$/, '')
    .replace(/\.git$/, '');

/**
 * Repository allowed by the project's sourceRepos, as Argo CD's AppProject.IsSourcePermitted
 * decides: both sides normalised (case, trailing "/" and ".git"), "*" not crossing "/", any
 * match allows and a deny entry ("!…") that the repository hits forbids.
 */
export function repoAllowed(project: AppProjectJson | undefined, repoURL: string): boolean {
  if (!project) return true;
  const src = normRepo(repoURL);
  let any = false;
  for (const r of project.spec?.sourceRepos || []) {
    const deny = r.startsWith('!');
    const pattern = deny ? `!${normRepo(r.slice(1))}` : normRepo(r);
    if (globNeg(pattern, src, '/')) any = true;
    else if (deny) return false;
  }
  return any;
}

export interface Dest {
  server?: string;
  name?: string;
  namespace?: string;
}

/** Glob where a leading "!" inverts the match, as Argo CD's project checks use it. */
function globNeg(pattern: string, value: string, separator?: string): boolean {
  return pattern.startsWith('!')
    ? !globMatch(pattern.slice(1), value, separator)
    : globMatch(pattern, value, separator);
}

const isDeny = (p?: string) => !!p && p.startsWith('!');

/**
 * Destination allowed by the project, following Argo CD's AppProject.isDestinationMatched: some
 * entry matches the server (or name) and the namespace, and no deny entry ("!…") excludes it.
 */
export function destinationAllowed(project: AppProjectJson | undefined, d: Dest): boolean {
  if (!project) return true;
  const server = (d.server || '').replace(/\/+$/, '');
  const ns = d.namespace || '';
  let any = false;
  for (const item of project.spec?.destinations || []) {
    const itemServer = (item.server || '').replace(/\/+$/, '');
    const nameM = !!d.name && globNeg(item.name || '', d.name);
    const serverM = !!server && globNeg(itemServer, server);
    const nsM = globNeg(item.namespace || '', ns);
    // A deny entry that names this cluster vetoes it, whatever else matches.
    if (nsM) {
      if (isDeny(item.name) && !!d.name && globMatch(item.name!.slice(1), d.name)) return false;
      if (isDeny(itemServer) && !!server && globMatch(itemServer.slice(1), server)) return false;
    }
    if ((serverM || nameM) && nsM) any = true;
    // Argo CD knows both the name and the server of a destination; the form has only one, so a
    // deny entry is applied only to the part that is set.
    else if (
      nsM &&
      ((!!d.name && !nameM && isDeny(item.name)) || (!!server && !serverM && isDeny(itemServer)))
    )
      return false;
    else if (!nsM && isDeny(item.namespace) && (serverM || nameM)) return false;
  }
  return any;
}

export interface Suggestion {
  value: string;
  /** Where it comes from, shown next to it ("project default", "app guestbook", …). */
  from: string;
}

function add(list: Suggestion[], value: string | undefined, from: string) {
  const v = value?.trim();
  if (!v || v.includes('*') || v.startsWith('!')) return;
  if (!list.some(s => s.value === v)) list.push({ value: v, from });
}

/** Repository URLs: the project's (exact) sourceRepos, then those of existing apps and sets. */
export function repoSuggestions(
  project: AppProjectJson | undefined,
  apps: ApplicationJson[],
  appSets: ApplicationSetJson[]
): Suggestion[] {
  const out: Suggestion[] = [];
  for (const r of project?.spec?.sourceRepos || [])
    add(out, r, `project ${project!.metadata.name}`);
  for (const a of apps)
    for (const s of sourcesOf(a.spec)) add(out, s.repoURL, `app ${a.metadata.name}`);
  for (const set of appSets) {
    const t = set.spec?.template?.spec;
    for (const s of [t?.source, ...(t?.sources || [])])
      if (s?.repoURL && !s.repoURL.includes('{{')) add(out, s.repoURL, `set ${set.metadata.name}`);
  }
  return project ? out.filter(s => repoAllowed(project, s.value)) : out;
}

export interface ClusterSuggestion {
  /** What goes into the destination: a server URL or an Argo CD cluster name. */
  server?: string;
  name?: string;
  label: string;
  from: string;
}

/**
 * Destination clusters: the cluster Argo CD runs in, the project's destinations, destinations of
 * existing apps, and the clusters Headlamp knows (by API server URL). Argo CD's own cluster list
 * lives in Secrets the plugin does not read, so Headlamp clusters are a best guess and are labelled
 * as such.
 */
export function clusterSuggestions(
  project: AppProjectJson | undefined,
  apps: ApplicationJson[],
  headlamp: Array<{ name: string; server?: string }>
): ClusterSuggestion[] {
  const out: ClusterSuggestion[] = [];
  const push = (s: ClusterSuggestion) => {
    const key = s.server ? `s:${s.server.replace(/\/+$/, '')}` : `n:${s.name}`;
    if (!out.some(o => (o.server ? `s:${o.server.replace(/\/+$/, '')}` : `n:${o.name}`) === key))
      out.push(s);
  };
  push({ server: IN_CLUSTER, label: `${IN_CLUSTER} (in-cluster)`, from: 'Argo CD' });
  for (const d of project?.spec?.destinations || []) {
    if (d.server && !d.server.includes('*') && !d.server.startsWith('!'))
      push({ server: d.server, label: d.server, from: `project ${project!.metadata.name}` });
    if (d.name && !d.name.includes('*') && !d.name.startsWith('!'))
      push({ name: d.name, label: d.name, from: `project ${project!.metadata.name}` });
  }
  for (const a of apps) {
    const d = a.spec?.destination;
    if (d?.name) push({ name: d.name, label: d.name, from: `app ${a.metadata.name}` });
    else if (d?.server) push({ server: d.server, label: d.server, from: `app ${a.metadata.name}` });
  }
  for (const c of headlamp)
    if (c.server) push({ server: c.server, label: `${c.server} (${c.name})`, from: 'Headlamp' });
  return out;
}

/** Namespaces the project names for this cluster (exact entries only). */
export function projectNamespaces(project: AppProjectJson | undefined, d: Dest): string[] {
  const out = new Set<string>();
  for (const e of project?.spec?.destinations || []) {
    const ns = e.namespace || '';
    if (!ns || ns.includes('*') || ns.startsWith('!')) continue;
    if (
      (e.server && d.server && globMatch(e.server, d.server)) ||
      (e.name && d.name && globMatch(e.name, d.name))
    )
      out.add(ns);
  }
  return [...out].sort();
}

/** Revisions, paths and charts already used with this repository, as hints. */
export function sourceHints(apps: ApplicationJson[], repoURL: string) {
  const want = normRepo(repoURL);
  const revisions: Suggestion[] = [];
  const paths: Suggestion[] = [];
  const charts: Suggestion[] = [];
  if (!want) return { revisions, paths, charts };
  for (const a of apps)
    for (const s of sourcesOf(a.spec)) {
      if (!s.repoURL || normRepo(s.repoURL) !== want) continue;
      const from = `app ${a.metadata.name}`;
      add(revisions, s.targetRevision, from);
      add(paths, s.path, from);
      add(charts, s.chart, from);
    }
  return { revisions, paths, charts };
}
