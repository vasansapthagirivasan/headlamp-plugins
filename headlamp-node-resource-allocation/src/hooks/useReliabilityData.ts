import { K8s } from '@kinvolk/headlamp-plugin/lib';
import { useMemo } from 'react';
import { toPod } from '../model/adapters';
import { classifyApiError } from '../model/errors';
import { RawList, RawPod } from '../model/raw';
import {
  disruptions,
  evictionExposure,
  nearLimits,
  oomFindings,
  restartFindings,
} from '../model/risks';
import { standalonePods } from '../model/standalone';
import { REFRESH } from '../settings';
import { PATHS } from './paths';
import { usePolled } from './usePolled';
import { useWorkloadData } from './useWorkloadData';

/** Workload data plus Failed Pods (evictions), on the slow cadence: 1 extra request / 2 min. */
export function useReliabilityData() {
  const cluster = K8s.useCluster();
  const base = useWorkloadData();
  const failedQ = usePolled<RawList<RawPod>>(PATHS.failedPods, REFRESH.podMetricsMs, cluster);
  const failed = useMemo(() => (failedQ.data?.items ?? []).map(toPod), [failedQ.data]);

  const oom = useMemo(
    () => oomFindings(base.pods, base.containerUsage),
    [base.pods, base.containerUsage]
  );
  const exposure = useMemo(
    () => evictionExposure(base.pods, base.podUsage),
    [base.pods, base.podUsage]
  );
  const limits = useMemo(
    () => nearLimits(base.pods, base.containerUsage),
    [base.pods, base.containerUsage]
  );
  const disrupted = useMemo(() => disruptions(base.pods, failed), [base.pods, failed]);
  const restarts = useMemo(() => restartFindings(base.pods), [base.pods]);
  const standalone = useMemo(
    () => standalonePods(base.pods, base.ephRows),
    [base.pods, base.ephRows]
  );

  return {
    ...base,
    oom,
    exposure,
    limits,
    disrupted,
    restarts,
    standalone,
    failedError: failedQ.error,
    failedErrorKind: failedQ.error ? classifyApiError(failedQ.error) : null,
    refresh: () => {
      base.refresh();
      failedQ.refresh();
    },
  };
}
