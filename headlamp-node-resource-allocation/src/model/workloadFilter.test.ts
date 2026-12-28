/* eslint-disable no-magic-numbers -- test fixtures are literal manifests */
import { describe, expect, it } from 'vitest';
import {
  DEFAULT_WORKLOAD_FILTER,
  filterFromSearch,
  isDefaultFilter,
  searchWithFilter,
  WorkloadFilter,
} from './workloadFilter';

const f: WorkloadFilter = {
  terms: ['db', 'ns:shop, team-a'],
  namespaces: ['shop'],
  kinds: ['StatefulSet', 'Deployment'],
  qos: 'Burstable',
  provisioning: 'over',
  health: 'All',
  problematic: true,
};

describe('workload filter in the URL', () => {
  it('round-trips every field, lists included', () => {
    expect(filterFromSearch(searchWithFilter('', f))).toEqual(f);
  });
  it('keeps unrelated parameters such as table paging', () => {
    const s = searchWithFilter('?perPage=50&q=old', { ...DEFAULT_WORKLOAD_FILTER, terms: ['web'] });
    expect(new URLSearchParams(s).get('perPage')).toBe('50');
    expect(new URLSearchParams(s).getAll('q')).toEqual(['web']);
  });
  it('writes nothing for the default filter and reads an empty URL as default', () => {
    expect(searchWithFilter('', DEFAULT_WORKLOAD_FILTER)).toBe('');
    expect(isDefaultFilter(filterFromSearch(''))).toBe(true);
    expect(isDefaultFilter(f)).toBe(false);
  });
});
