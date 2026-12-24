/** Pod QoS class: decides eviction order under node pressure. */
import { ContainerLike, parseResource, PodSpecLike } from './podResources';

export type QoS = 'Guaranteed' | 'Burstable' | 'BestEffort';
export const QOS_ORDER: QoS[] = ['Guaranteed', 'Burstable', 'BestEffort'];

const has = (c: ContainerLike, kind: 'requests' | 'limits', r: string): boolean =>
  c.resources?.[kind]?.[r] !== undefined;

/** Uses status.qosClass when the kubelet reported it, otherwise derives it from the spec. */
export function qosOf(pod: { qosClass?: string; spec?: PodSpecLike }): QoS {
  if (pod.qosClass && (QOS_ORDER as string[]).includes(pod.qosClass)) return pod.qosClass as QoS;
  const all = [...(pod.spec?.containers ?? []), ...(pod.spec?.initContainers ?? [])];
  const anySet = all.some(c =>
    ['cpu', 'memory'].some(r => has(c, 'requests', r) || has(c, 'limits', r))
  );
  if (!anySet) return 'BestEffort';
  const guaranteed = all.every(c =>
    ['cpu', 'memory'].every(r => {
      // Compare parsed values ("1" == "1000m"). A request defaults to the limit when unset.
      const limit = parseResource(r, c.resources?.limits?.[r]);
      const request = parseResource(r, c.resources?.requests?.[r]) ?? limit;
      return limit !== null && request === limit;
    })
  );
  return guaranteed ? 'Guaranteed' : 'Burstable';
}

export function countQoS(
  pods: Array<{ qosClass?: string; spec?: PodSpecLike }>
): Record<QoS, number> {
  const counts: Record<QoS, number> = { Guaranteed: 0, Burstable: 0, BestEffort: 0 };
  for (const p of pods) counts[qosOf(p)]++;
  return counts;
}
