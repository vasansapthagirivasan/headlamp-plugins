import { ApiProxy, K8s } from '@kinvolk/headlamp-plugin/lib';
import { useEffect, useMemo, useState } from 'react';
import { classifyApiError } from '../model/errors';
import {
  Candidate,
  detectCandidates,
  instantPath,
  parsePromResponse,
  PromSeries,
  rangePath,
  ServiceLike,
} from '../model/prom';
import { RawList } from '../model/raw';
import { PromEndpoint, REFRESH, useSettings } from '../settings';
import { PATHS } from './paths';
import { usePolled } from './usePolled';

/** Services change rarely: list them at a fifth of the object cadence. */
const SERVICE_LIST_SLOWDOWN = 5;

interface RawService {
  metadata?: { name?: string; namespace?: string };
  spec?: { ports?: Array<{ name?: string; port: number }> };
}

export type PromState =
  | { status: 'off' }
  | { status: 'detecting' }
  | { status: 'not-found'; note: string }
  | { status: 'error'; endpoint: PromEndpoint; note: string }
  | { status: 'ready'; endpoint: PromEndpoint; label: string };

/** GET through the API server's service proxy, as the signed-in user. */
export async function promRequest(path: string): Promise<PromSeries[]> {
  const raw = await ApiProxy.request(path, {}, false, true);
  return parsePromResponse(raw);
}

const describe = (err: unknown): string => {
  const kind = classifyApiError(err);
  if (kind === 'forbidden')
    return 'Permission denied: needs get on services/proxy for this service.';
  if (kind === 'not-found') return 'Service or query API not found at this address.';
  return err instanceof Error ? err.message : String(err);
};

/**
 * Resolves the metrics-history endpoint: off, the configured service, or the first detected
 * Prometheus-compatible service that answers `up`. Probes once per endpoint.
 */
export function usePrometheus() {
  const settings = useSettings();
  const cluster = K8s.useCluster();
  const wantList = settings.promMode === 'auto';
  const svcQ = usePolled<RawList<RawService>>(
    wantList ? PATHS.services : null,
    REFRESH.objectsMs * SERVICE_LIST_SLOWDOWN,
    cluster
  );
  const candidates: Candidate[] = useMemo(() => {
    if (settings.promMode === 'manual')
      return [
        {
          ...settings.prom,
          label: `${settings.prom.namespace}/${settings.prom.service}:${settings.prom.port}`,
        },
      ];
    const services: ServiceLike[] = (svcQ.data?.items ?? []).map(s => ({
      namespace: s.metadata?.namespace ?? '',
      name: s.metadata?.name ?? '',
      ports: s.spec?.ports ?? [],
    }));
    return detectCandidates(services);
  }, [settings.promMode, settings.prom, svcQ.data]);

  const [state, setState] = useState<PromState>({ status: 'detecting' });
  const signature = JSON.stringify([settings.promMode, candidates.map(c => c.label), cluster]);

  useEffect(() => {
    if (settings.promMode === 'off') {
      setState({ status: 'off' });
      return;
    }
    if (wantList && !svcQ.data && !svcQ.error) {
      setState({ status: 'detecting' });
      return;
    }
    if (!candidates.length) {
      setState({
        status: 'not-found',
        note: svcQ.error
          ? `Cannot list services to detect Prometheus (${describe(
              svcQ.error
            )}). Set the service in settings.`
          : 'No Prometheus or VictoriaMetrics service found. Set one in settings if it has a custom name.',
      });
      return;
    }
    let cancelled = false;
    (async () => {
      setState({ status: 'detecting' });
      const errors: string[] = [];
      const probe = async (c: Candidate): Promise<Candidate | null> => {
        try {
          await promRequest(instantPath(c, 'up'));
          return c;
        } catch (e) {
          errors.push(`${c.label}: ${describe(e)}`);
          return null;
        }
      };
      // Probe one at a time, stopping at the first that answers.
      const found = await candidates.reduce<Promise<Candidate | null>>(
        async (acc, c) => (await acc) ?? probe(c),
        Promise.resolve(null)
      );
      if (cancelled) return;
      if (found) setState({ status: 'ready', endpoint: found, label: found.label });
      else setState({ status: 'error', endpoint: candidates[0], note: errors.join(' · ') });
    })();
    return () => {
      cancelled = true;
    };
    // signature captures every input that changes the outcome
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [signature, !!svcQ.data, !!svcQ.error]);

  return state;
}

/** Runs a set of instant or range queries when `enabled`, re-running when `deps` change. */
export function usePromQueries<K extends string>(
  endpoint: PromEndpoint | null,
  queries: Record<K, string> | null,
  range: { start: number; end: number; step: number } | null,
  nonce: number
) {
  const [data, setData] = useState<Partial<Record<K, PromSeries[]>>>({});
  const [errors, setErrors] = useState<Partial<Record<K, string>>>({});
  const [loading, setLoading] = useState(false);
  const [updatedAt, setUpdatedAt] = useState<number | null>(null);
  const sig = JSON.stringify([endpoint, queries, range, nonce]);

  useEffect(() => {
    if (!endpoint || !queries) return;
    let cancelled = false;
    setLoading(true);
    const entries = Object.entries(queries) as Array<[K, string]>;
    (async () => {
      const results = await Promise.all(
        entries.map(async ([k, q]) => {
          try {
            const path = range
              ? rangePath(endpoint, q, range.start, range.end, range.step)
              : instantPath(endpoint, q);
            return [k, await promRequest(path), null] as const;
          } catch (e) {
            return [k, [] as PromSeries[], describe(e)] as const;
          }
        })
      );
      if (cancelled) return;
      setData(
        Object.fromEntries(results.map(([k, v]) => [k, v])) as Partial<Record<K, PromSeries[]>>
      );
      setErrors(
        Object.fromEntries(results.filter(([, , e]) => e).map(([k, , e]) => [k, e])) as Partial<
          Record<K, string>
        >
      );
      setUpdatedAt(Date.now());
      setLoading(false);
    })();
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sig]);

  return { data, errors, loading, updatedAt };
}
