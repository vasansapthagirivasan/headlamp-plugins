/**
 * "What is using this node": requests on one node rolled up by owning workload, for the
 * composition bar. Shares are of the node's ALLOCATABLE, so the bar's empty end is free.
 */
import { PodRow } from './adapters';
import { countsTowardNode } from './aggregate';
import { podResources } from './podResources';
import { ownerOf } from './workloads';

export type CompositionResource = 'cpu' | 'memory' | 'ephemeral';

export interface CompositionSlice {
  key: string;
  name: string;
  namespace: string;
  kind: string;
  value: number;
  pods: number;
}

const OTHERS = 'others';

const requestOf = (pod: PodRow, r: CompositionResource): number => {
  const res = podResources(pod.spec, pod.status);
  const pick: Record<CompositionResource, number> = {
    cpu: res.cpuRequest.value,
    memory: res.memoryRequest.value,
    ephemeral: res.ephemeralRequest.value,
  };
  return pick[r];
};

/** The `top` largest workloads by request, then one "others" slice; zero-request ones dropped. */
export function nodeComposition(
  pods: PodRow[],
  resource: CompositionResource,
  top: number
): CompositionSlice[] {
  const byOwner = pods.filter(countsTowardNode).reduce((m, pod) => {
    const o = ownerOf(pod);
    const key = `${pod.namespace}/${o.kind}/${o.name}`;
    const prev = m.get(key);
    const value = requestOf(pod, resource);
    m.set(key, {
      key,
      name: o.name,
      namespace: pod.namespace,
      kind: o.kind,
      value: (prev?.value ?? 0) + value,
      pods: (prev?.pods ?? 0) + 1,
    });
    return m;
  }, new Map<string, CompositionSlice>());
  const sorted = [...byOwner.values()].filter(s => s.value > 0).sort((a, b) => b.value - a.value);
  const rest = sorted.slice(top);
  const others: CompositionSlice[] = rest.length
    ? [
        {
          key: OTHERS,
          name: `others (${rest.length})`,
          namespace: '',
          kind: '',
          value: rest.reduce((s, x) => s + x.value, 0),
          pods: rest.reduce((s, x) => s + x.pods, 0),
        },
      ]
    : [];
  return [...sorted.slice(0, top), ...others];
}
