/**
 * The Workloads page filter and its URL form, so a filtered view can be bookmarked or shared:
 *   ?q=db&q=ns:shop&kind=StatefulSet&kind=Deployment&qos=Burstable&problematic=1
 * Repeated keys carry lists; anything else in the URL (Headlamp's own table paging) is kept.
 */

export interface WorkloadFilter {
  terms: string[];
  namespaces: string[];
  kinds: string[];
  qos: string;
  provisioning: string;
  health: string;
  problematic: boolean;
}

export const ALL = 'All';

export const DEFAULT_WORKLOAD_FILTER: WorkloadFilter = {
  terms: [],
  namespaces: [],
  kinds: [],
  qos: ALL,
  provisioning: ALL,
  health: ALL,
  problematic: false,
};

const LIST_KEYS = { terms: 'q', namespaces: 'ns', kinds: 'kind' } as const;
const ONE_KEYS = { qos: 'qos', provisioning: 'prov', health: 'health' } as const;
const PROBLEMATIC_KEY = 'problematic';
const OWN_KEYS = [...Object.values(LIST_KEYS), ...Object.values(ONE_KEYS), PROBLEMATIC_KEY];

export function filterFromSearch(search: string): WorkloadFilter {
  const p = new URLSearchParams(search);
  const lists = Object.fromEntries(
    Object.entries(LIST_KEYS).map(([field, key]) => [field, p.getAll(key).filter(Boolean)])
  );
  const ones = Object.fromEntries(
    Object.entries(ONE_KEYS).map(([field, key]) => [field, p.get(key) || ALL])
  );
  return {
    ...DEFAULT_WORKLOAD_FILTER,
    ...lists,
    ...ones,
    problematic: p.get(PROBLEMATIC_KEY) === '1',
  };
}

/** `search` with the filter's keys replaced; other parameters are left as they are. */
export function searchWithFilter(search: string, f: WorkloadFilter): string {
  const p = new URLSearchParams(search);
  OWN_KEYS.forEach(k => p.delete(k));
  Object.entries(LIST_KEYS).forEach(([field, key]) =>
    f[field as keyof typeof LIST_KEYS].forEach(v => p.append(key, v))
  );
  Object.entries(ONE_KEYS).forEach(([field, key]) => {
    const v = f[field as keyof typeof ONE_KEYS];
    if (v !== ALL) p.set(key, v);
  });
  if (f.problematic) p.set(PROBLEMATIC_KEY, '1');
  const s = p.toString();
  return s ? `?${s}` : '';
}

export const isDefaultFilter = (f: WorkloadFilter): boolean =>
  JSON.stringify(f) === JSON.stringify(DEFAULT_WORKLOAD_FILTER);
