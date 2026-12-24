/**
 * The snapshot a module needs, from the shared poll cache. Hooks are called for every source in
 * a fixed order (React rules); sources a module does not ask for are disabled, not fetched.
 */
import { useMemo } from 'react';
import { EMPTY_SNAPSHOT, Snapshot, SnapshotKey } from '../model/snapshot';
import { SourceKey, SOURCES } from './sources';
import { combine, ListState, useDiscovery, useListWith } from './useResources';

const KNOWN: Record<string, boolean> = { ok: true, 'not-installed': true };
const ALL_KEYS = Object.keys(SOURCES) as SourceKey[];

export interface SnapshotState {
  snapshot: Snapshot;
  lists: Partial<Record<SnapshotKey, ListState<unknown>>>;
  updatedAt: number | null;
  loading: boolean;
  /** At least one requested list has not answered yet (first load). */
  initialLoading: boolean;
  refresh: () => void;
  /** Requested lists that are forbidden, not installed, failed or stale. */
  problems: Array<ListState<unknown>>;
}

export function useSnapshot(keys: readonly SnapshotKey[]): SnapshotState {
  const discovery = useDiscovery();
  const wanted = new Set<string>(keys);
  // Fixed hook order: one call per source, disabled unless requested.
  // eslint-disable-next-line react-hooks/rules-of-hooks -- ALL_KEYS is a constant-length list
  const states = ALL_KEYS.map(k => useListWith<unknown>(k, wanted.has(k), discovery));
  const requested = states.filter(s => wanted.has(s.key));
  const signature = requested.map(s => `${s.key}:${s.status}:${s.updatedAt}`).join('|');

  return useMemo(() => {
    const snapshot: Snapshot = { ...EMPTY_SNAPSHOT };
    const lists: SnapshotState['lists'] = {};
    requested.forEach(s => {
      const k = s.key as SnapshotKey;
      lists[k] = s;
      // An API that is not served has no objects (known empty); forbidden, failed and loading
      // lists stay null (unknown) so models never mistake a permission gap for "none".
      (snapshot as unknown as Record<string, unknown>)[k] = KNOWN[s.status] ? s.items : null;
    });
    return { snapshot, lists, ...combine(requested) };
    // The signature captures every change that matters.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [signature]);
}
