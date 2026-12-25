/**
 * Decodes the Helm storage records the Release page needs (the selected release's revisions),
 * on demand and once: a record for a given revision never changes its manifest. Each record is
 * read with a single-object list (fieldSelector on the name) so only `list secrets` is needed,
 * and is reduced to chart metadata plus redacted manifest objects inside decodeHelmRecord
 * before it is cached: Helm values and Secret contents never reach the cache or the page.
 */
import { ApiProxy, K8s } from '@kinvolk/headlamp-plugin/lib';
import { useEffect, useMemo, useState } from 'react';
import { classifyApiError } from '../model/errors';
import { decodeHelmRecord, HelmRecord } from '../model/release/helm';
import { useSettings } from '../settings';

export interface RecordRef {
  namespace: string;
  name: string;
  storage: 'Secret' | 'ConfigMap';
}

/** Per record name: the decoded record, 'loading', or why it is not available. */
export type RecordState = HelmRecord | 'loading' | string;

const cache = new Map<string, Promise<HelmRecord>>();
const NOT_FOUND = 404;

interface RawList {
  items?: Array<{ data?: Record<string, string> }>;
}

const FAILURE_TEXT: Record<string, string> = {
  forbidden:
    'No permission to read Helm release records (needs list on Secrets in the release namespace).',
  unauthorized: 'Not signed in to the cluster.',
  'not-found': 'The Helm record no longer exists (Helm keeps --history-max revisions).',
};

async function load(cluster: string | null, ref: RecordRef): Promise<HelmRecord> {
  const key = `${cluster ?? ''}|${ref.storage}|${ref.namespace}/${ref.name}`;
  const hit = cache.get(key);
  if (hit) return hit;
  const resource = ref.storage === 'Secret' ? 'secrets' : 'configmaps';
  const path = `/api/v1/namespaces/${encodeURIComponent(
    ref.namespace
  )}/${resource}?fieldSelector=${encodeURIComponent(`metadata.name=${ref.name}`)}`;
  const run = (async () => {
    try {
      const raw = (await ApiProxy.request(path, {}, false, true)) as RawList;
      const field = raw.items?.[0]?.data?.release;
      if (!field) throw Object.assign(new Error('not found'), { status: NOT_FOUND });
      return await decodeHelmRecord(field, ref.storage === 'Secret');
    } catch (e) {
      cache.delete(key);
      throw e;
    }
  })();
  cache.set(key, run);
  return run;
}

export function useHelmRecords(refs: RecordRef[]): Map<string, RecordState> {
  const cluster = K8s.useCluster();
  const settings = useSettings();
  const [state, setState] = useState<Map<string, RecordState>>(new Map());
  const signature = refs.map(r => `${r.storage}:${r.namespace}/${r.name}`).join('|');
  useEffect(() => {
    if (!settings.readHelmReleases) return undefined;
    let cancelled = false;
    setState(new Map(refs.map(r => [r.name, 'loading'])));
    const one = async (ref: RecordRef) => {
      let value: RecordState;
      try {
        value = await load(cluster, ref);
      } catch (e) {
        value =
          FAILURE_TEXT[classifyApiError(e)] ??
          `Could not decode the Helm record: ${(e as Error)?.message ?? e}`;
      }
      if (!cancelled) setState(prev => new Map(prev).set(ref.name, value));
    };
    refs.forEach(one);
    return () => {
      cancelled = true;
    };
    // The signature identifies the refs.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [signature, cluster, settings.readHelmReleases]);
  return useMemo(() => {
    if (settings.readHelmReleases) return state;
    const off = 'Decoding Helm records is turned off in the toolkit settings.';
    return new Map(refs.map(r => [r.name, off]));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [state, settings.readHelmReleases, signature]);
}
