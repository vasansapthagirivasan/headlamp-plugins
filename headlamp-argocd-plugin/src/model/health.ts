/**
 * Health of live Kubernetes objects, following Argo CD's built-in health checks
 * (gitops-engine pkg/health). Argo CD 3.x no longer stores per-resource health in the
 * Application status by default, so the plugin computes it from the objects themselves.
 * Pure: no Headlamp imports.
 */
import { HealthStatus, KubeJson } from './types';

export interface LiveHealth {
  status: HealthStatus;
  message?: string;
  /** Short facts for the tree ("2/3 ready", "Bound", …). */
  facts: string[];
}

interface Cond {
  type?: string;
  status?: string;
  reason?: string;
  message?: string;
}

type Obj = KubeJson & {
  metadata: KubeJson['metadata'] & { generation?: number };
  spec?: Record<string, unknown>;
  status?: Record<string, unknown>;
};

const num = (v: unknown) => (typeof v === 'number' ? v : 0);

function cond(o: Obj, type: string): Cond | undefined {
  return ((o.status?.conditions as Cond[] | undefined) || []).find(c => c.type === type);
}

function observed(o: Obj): boolean {
  const g = o.metadata.generation;
  const og = o.status?.observedGeneration as number | undefined;
  return g === undefined || og === undefined || og >= g;
}

function deployment(o: Obj): LiveHealth {
  const desired = o.spec?.replicas === undefined ? 1 : num(o.spec?.replicas);
  const updated = num(o.status?.updatedReplicas);
  const available = num(o.status?.availableReplicas);
  const total = num(o.status?.replicas);
  const facts = [`${available}/${desired} ready`];
  if (o.spec?.paused) return { status: 'Suspended', message: 'Deployment is paused', facts };
  const progressing = cond(o, 'Progressing');
  if (progressing?.reason === 'ProgressDeadlineExceeded')
    return { status: 'Degraded', message: progressing.message, facts };
  if (!observed(o))
    return { status: 'Progressing', message: 'Waiting for rollout to start', facts };
  if (updated < desired)
    return { status: 'Progressing', message: `${updated} of ${desired} updated`, facts };
  if (total > updated)
    return { status: 'Progressing', message: `${total - updated} old replicas pending`, facts };
  if (available < updated)
    return { status: 'Progressing', message: `${available} of ${updated} available`, facts };
  return { status: 'Healthy', facts };
}

function statefulSet(o: Obj): LiveHealth {
  const desired = o.spec?.replicas === undefined ? 1 : num(o.spec?.replicas);
  const ready = num(o.status?.readyReplicas);
  const facts = [`${ready}/${desired} ready`];
  if (!observed(o))
    return { status: 'Progressing', message: 'Waiting for rollout to start', facts };
  const strategy = (o.spec?.updateStrategy as { type?: string } | undefined)?.type;
  if (
    strategy !== 'OnDelete' &&
    o.status?.updateRevision &&
    o.status?.currentRevision !== o.status?.updateRevision
  )
    return { status: 'Progressing', message: 'Rolling update in progress', facts };
  if (ready < desired)
    return { status: 'Progressing', message: `${ready} of ${desired} ready`, facts };
  return { status: 'Healthy', facts };
}

function daemonSet(o: Obj): LiveHealth {
  const desired = num(o.status?.desiredNumberScheduled);
  const available = num(o.status?.numberAvailable);
  const updated = num(o.status?.updatedNumberScheduled);
  const facts = [`${available}/${desired} ready`];
  if (!observed(o))
    return { status: 'Progressing', message: 'Waiting for rollout to start', facts };
  if (updated < desired)
    return { status: 'Progressing', message: `${updated} of ${desired} updated`, facts };
  if (available < desired)
    return { status: 'Progressing', message: `${available} of ${desired} available`, facts };
  return { status: 'Healthy', facts };
}

function job(o: Obj): LiveHealth {
  const failed = cond(o, 'Failed');
  const complete = cond(o, 'Complete');
  const facts = [`${num(o.status?.succeeded)} succeeded`];
  if (failed?.status === 'True') return { status: 'Degraded', message: failed.message, facts };
  if (complete?.status === 'True') return { status: 'Healthy', facts };
  if (o.spec?.suspend) return { status: 'Suspended', message: 'Job is suspended', facts };
  return { status: 'Progressing', message: `${num(o.status?.active)} active`, facts };
}

function pvc(o: Obj): LiveHealth {
  const phase = (o.status?.phase as string) || 'Unknown';
  const facts = [phase];
  if (phase === 'Bound') return { status: 'Healthy', facts };
  if (phase === 'Pending') return { status: 'Progressing', message: 'Waiting for a volume', facts };
  if (phase === 'Lost') return { status: 'Degraded', message: 'Volume lost', facts };
  return { status: 'Unknown', facts };
}

function service(o: Obj): LiveHealth {
  const type = (o.spec?.type as string) || 'ClusterIP';
  const facts = [type];
  if (type === 'LoadBalancer') {
    const ingress = (o.status?.loadBalancer as { ingress?: unknown[] } | undefined)?.ingress;
    if (!ingress?.length)
      return { status: 'Progressing', message: 'Waiting for an address', facts };
  }
  return { status: 'Healthy', facts };
}

/** Health of a live object, or undefined for kinds without a health check (ConfigMap, …). */
export function liveHealth(kind: string, obj: KubeJson): LiveHealth | undefined {
  const o = obj as Obj;
  switch (kind) {
    case 'Deployment':
      return deployment(o);
    case 'StatefulSet':
      return statefulSet(o);
    case 'DaemonSet':
      return daemonSet(o);
    case 'Job':
      return job(o);
    case 'PersistentVolumeClaim':
      return pvc(o);
    case 'Service':
      return service(o);
    default:
      return undefined;
  }
}

/** Container images of a workload or pod template. */
export function imagesOf(obj: KubeJson): string[] {
  const spec = (obj as Obj).spec as
    | {
        template?: { spec?: { containers?: Array<{ image?: string }> } };
        containers?: Array<{ image?: string }>;
      }
    | undefined;
  const containers = spec?.template?.spec?.containers || spec?.containers || [];
  return containers.map(c => c.image).filter((i): i is string => !!i);
}
