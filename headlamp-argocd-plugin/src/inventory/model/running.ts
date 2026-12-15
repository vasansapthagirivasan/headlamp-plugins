/**
 * Whether a release's workloads really run (the Running chip), and which image stands for it
 * (the Images column). Pure: no Headlamp imports.
 */
import { ObjectRef, Status } from './release';
import { Joined, Workload } from './workloads';

export type RunningKind = 'ready' | 'progressing' | 'none' | 'forbidden' | 'unknown';
/** ok = all ready, warn = some, bad = none, idle = scaled to zero. */
export type Tone = 'ok' | 'warn' | 'bad' | 'idle' | 'info' | 'muted';

export interface Running {
  kind: RunningKind;
  ready: number;
  desired: number;
  tone: Tone;
  label: string;
  reason: string;
}

const kinds = (objs: ObjectRef[]) => [...new Set(objs.map(o => o.kind))].join(', ');

export function runningOf(configOnly: boolean, joined: Joined, status: Status): Running {
  const base = { ready: 0, desired: 0 };
  if (configOnly)
    return {
      ...base,
      kind: 'none',
      tone: 'muted',
      label: 'No workload',
      reason: 'The release only creates configuration (ConfigMaps, Secrets, RBAC and the like).',
    };
  const ws = joined.workloads;
  if (!ws.length) {
    if (joined.forbidden)
      return {
        ...base,
        kind: 'forbidden',
        tone: 'muted',
        label: 'No permission',
        reason: 'You may not list the workloads in this namespace.',
      };
    if (joined.missing.length)
      return {
        ...base,
        kind: 'none',
        tone: 'bad',
        label: 'No workload',
        reason: `Listed by the release but not found: ${joined.missing
          .map(o => `${o.kind} ${o.name}`)
          .join(', ')}`,
      };
    if (joined.untracked.length)
      return {
        ...base,
        kind: 'unknown',
        tone: 'muted',
        label: 'Unknown',
        reason: `Runs as ${kinds(joined.untracked)}; their state is not tracked yet.`,
      };
    return {
      ...base,
      kind: 'unknown',
      tone: 'muted',
      label: 'Unknown',
      reason: joined.unknown
        ? 'The workload lists could not be read.'
        : 'No workload of this release was found.',
    };
  }
  const ready = ws.reduce((s, w) => s + w.ready, 0);
  const desired = ws.reduce((s, w) => s + w.desired, 0);
  const rolling = ws.filter(w => w.updated !== undefined && w.updated < w.desired);
  const counts = `${ready}/${desired}`;
  if (rolling.length || (status.kind === 'progressing' && ready < desired))
    return {
      kind: 'progressing',
      ready,
      desired,
      tone: 'info',
      label: `Progressing ${counts}`,
      reason: rolling.length
        ? `Rolling out: ${rolling
            .map(w => `${w.name} ${w.updated}/${w.desired} updated`)
            .join(', ')}`
        : 'The release is being applied.',
    };
  const tone: Tone =
    desired === 0 ? 'idle' : ready === desired ? 'ok' : ready === 0 ? 'bad' : 'warn';
  const notReady = ws.filter(w => w.ready < w.desired);
  return {
    kind: 'ready',
    ready,
    desired,
    tone,
    label: `Ready ${counts}`,
    reason:
      desired === 0
        ? 'Scaled to zero.'
        : notReady.length
        ? `Not ready: ${notReady.map(w => `${w.name} ${w.ready}/${w.desired}`).join(', ')}`
        : `${ws.length} workload${ws.length === 1 ? '' : 's'}, all replicas ready.`,
  };
}

/** "registry/a/web:1.2@sha256:…" → "1.2"; no tag → "latest"; digest only → its first 12. */
export function imageTag(image: string): string {
  const [ref, digest] = image.split('@');
  const last = ref.split('/').pop() || ref;
  const i = last.indexOf(':');
  if (i >= 0) return last.slice(i + 1);
  return digest ? digest.replace(/^sha256:/, '').slice(0, 12) : 'latest';
}

/** "registry/a/web:1.2" → "web". */
export function imageName(image: string): string {
  const parts = image.split('@')[0].split('/');
  return (parts.pop() || image).split(':')[0];
}

export interface Images {
  main?: { workload: string; container: string; image: string };
  /** Containers besides the main one, over all workloads. */
  others: number;
  all: Array<{ workload: string; kind: string; container: string; image: string }>;
}

const tokens = (s: string) =>
  s
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(t => t.length >= 2);

/** How much a name shares with the release name. */
function overlap(a: string, release: string): number {
  const want = new Set(tokens(release));
  return tokens(a).filter(t => want.has(t)).length;
}

/**
 * The main workload is the one named like the release (or sharing most of its name), else the
 * first Deployment; its main container is the one named like the workload or the release, else
 * its first container.
 */
export function imagesOf(release: string, workloads: Workload[]): Images {
  const all = workloads.flatMap(w =>
    w.containers.map(c => ({ workload: w.name, kind: w.kind, container: c.name, image: c.image }))
  );
  if (!all.length) return { others: 0, all };
  const order = { Deployment: 0, StatefulSet: 1, DaemonSet: 2 };
  const ranked = workloads
    .filter(w => w.containers.length)
    .map((w, i) => ({
      w,
      score:
        (w.name === release ? 100 : 0) + overlap(w.name, release) * 10 - order[w.kind] - i / 100,
    }))
    .sort((a, b) => b.score - a.score);
  const w = ranked[0].w;
  const named = w.containers
    .filter(
      c =>
        c.name.length >= 2 &&
        (w.name.toLowerCase().includes(c.name.toLowerCase()) ||
          release.toLowerCase().includes(c.name.toLowerCase()))
    )
    .sort((a, b) => b.name.length - a.name.length)[0];
  const c = named || w.containers[0];
  return {
    main: { workload: w.name, container: c.name, image: c.image },
    others: all.length - 1,
    all,
  };
}
