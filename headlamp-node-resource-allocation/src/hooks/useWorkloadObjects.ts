import { K8s } from '@kinvolk/headlamp-plugin/lib';
import { useMemo } from 'react';
import { classifyApiError } from '../model/errors';
import { RawList } from '../model/raw';
import {
  cronJobOwners,
  HpaInfo,
  PdbInfo,
  RawHpa,
  RawPdb,
  RawWorkloadObject,
  toHpa,
  toPdb,
  toWorkloadObject,
  WorkloadObject,
} from '../model/workloadObjects';
import { REFRESH } from '../settings';
import { PATHS } from './paths';
import { Polled, usePolled } from './usePolled';

/** A kind the user cannot list (or the cluster does not serve): shown, never fatal. */
export interface ObjectGap {
  resource: string;
  reason: 'forbidden' | 'unavailable';
}

const gapOf = (resource: string, q: Polled<unknown>): ObjectGap | null => {
  if (!q.error) return null;
  return {
    resource,
    reason: classifyApiError(q.error) === 'forbidden' ? 'forbidden' : 'unavailable',
  };
};

/**
 * Controller objects, HPAs and PDBs: 7 cluster-wide lists on the slow cadence, shared through the
 * poll cache. Each is optional; a missing permission only removes what that list provides.
 */
export function useWorkloadObjects() {
  const cluster = K8s.useCluster();
  const ms = REFRESH.objectsMs;
  const deploy = usePolled<RawList<RawWorkloadObject>>(PATHS.deployments, ms, cluster);
  const sts = usePolled<RawList<RawWorkloadObject>>(PATHS.statefulSets, ms, cluster);
  const ds = usePolled<RawList<RawWorkloadObject>>(PATHS.daemonSets, ms, cluster);
  const jobs = usePolled<RawList<RawWorkloadObject>>(PATHS.jobs, ms, cluster);
  const cron = usePolled<RawList<RawWorkloadObject>>(PATHS.cronJobs, ms, cluster);
  const hpaQ = usePolled<RawList<RawHpa>>(PATHS.hpas, ms, cluster);
  const pdbQ = usePolled<RawList<RawPdb>>(PATHS.pdbs, ms, cluster);

  const objects: WorkloadObject[] = useMemo(
    () =>
      (
        [
          ['Deployment', deploy.data],
          ['StatefulSet', sts.data],
          ['DaemonSet', ds.data],
          ['Job', jobs.data],
          ['CronJob', cron.data],
        ] as const
      ).flatMap(([kind, list]) => (list?.items ?? []).map(item => toWorkloadObject(kind, item))),
    [deploy.data, sts.data, ds.data, jobs.data, cron.data]
  );
  /** null until the Jobs list loads: ownerOf() then falls back to the name heuristic. */
  const cronOwners = useMemo(
    () => (jobs.data ? cronJobOwners(jobs.data.items ?? []) : undefined),
    [jobs.data]
  );
  const cronOwned = useMemo(() => new Set(cronOwners?.keys() ?? []), [cronOwners]);
  const hpas: HpaInfo[] = useMemo(() => (hpaQ.data?.items ?? []).map(toHpa), [hpaQ.data]);
  const pdbs: PdbInfo[] = useMemo(() => (pdbQ.data?.items ?? []).map(toPdb), [pdbQ.data]);

  const gaps = [
    gapOf('deployments', deploy),
    gapOf('statefulsets', sts),
    gapOf('daemonsets', ds),
    gapOf('jobs', jobs),
    gapOf('cronjobs', cron),
    gapOf('horizontalpodautoscalers', hpaQ),
    gapOf('poddisruptionbudgets', pdbQ),
  ].filter((g): g is ObjectGap => g !== null);

  return {
    objects,
    cronOwners,
    cronOwned,
    hpas,
    pdbs,
    gaps,
    hpaAvailable: !hpaQ.error && !!hpaQ.data,
    pdbAvailable: !pdbQ.error && !!pdbQ.data,
    refresh: () => [deploy, sts, ds, jobs, cron, hpaQ, pdbQ].forEach(q => q.refresh()),
  };
}
