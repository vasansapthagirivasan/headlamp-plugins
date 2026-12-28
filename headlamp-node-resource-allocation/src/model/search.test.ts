/* eslint-disable no-magic-numbers -- test fixtures are literal manifests */
import { describe, expect, it } from 'vitest';
import { isEmptyQuery, isGeneratedLabel, parseTerms, Searchable, searchMatch } from './search';

const w = (name: string, o: Partial<Searchable> = {}): Searchable => ({
  name,
  namespace: 'shop',
  kind: 'Deployment',
  podLabels: {},
  ...o,
});
const run = (terms: string[], rows: Searchable[]) =>
  rows.filter(r => searchMatch(r, parseTerms(terms)).ok).map(r => r.name);

const rows = [
  w('orders-db', { kind: 'StatefulSet' }),
  w('users-db', { namespace: 'team-a', kind: 'StatefulSet' }),
  w('web'),
  w('web-test', { namespace: 'team-a' }),
  w('cache', { kind: 'StatefulSet', podLabels: { tier: 'db' } }),
  w('migrate', {
    kind: 'Job',
    podLabels: { 'controller-uid': '1efdbbfc-f6ee-4f57-9b82-9ff7a060982f', 'job-name': 'migrate' },
  }),
];

describe('parseTerms', () => {
  it('splits prefixes, comma lists and exclusions', () => {
    expect(
      parseTerms(['db', 'ns:shop, team-a', 'kind:StatefulSet', '-test', 'label:tier=db'])
    ).toEqual({
      words: ['db'],
      namespaces: ['shop', 'team-a'],
      kinds: ['statefulset'],
      labels: ['tier=db'],
      exclude: ['test'],
    });
  });
  it('treats unknown prefixes and a lone "-" as plain words', () => {
    expect(parseTerms(['app:web', '-']).words).toEqual(['app:web', '-']);
  });
  it('knows an empty query', () => {
    expect(isEmptyQuery(parseTerms(['', '  ']))).toBe(true);
    expect(isEmptyQuery(parseTerms(['db']))).toBe(false);
  });
});

describe('searchMatch', () => {
  it('matches any plain word (or)', () => {
    expect(run(['db', 'web'], rows)).toEqual(['orders-db', 'users-db', 'web', 'web-test', 'cache']);
  });
  it('combines different fields with and', () => {
    expect(run(['db', 'ns:shop'], rows)).toEqual(['orders-db', 'cache']);
    expect(run(['kind:state', 'ns:team-a'], rows)).toEqual(['users-db']);
  });
  it('excludes with -word', () => {
    expect(run(['web', '-test'], rows)).toEqual(['web']);
  });
  it('never matches generated labels such as a Job controller-uid', () => {
    expect(run(['db'], rows)).not.toContain('migrate');
    expect(isGeneratedLabel('pod-template-hash', '7d9f')).toBe(true);
    expect(isGeneratedLabel('owner-id', '1efdbbfc-f6ee-4f57-9b82-9ff7a060982f')).toBe(true);
    expect(isGeneratedLabel('tier', 'db')).toBe(false);
  });
  it('explains each match', () => {
    const q = parseTerms(['db']);
    expect(searchMatch(rows[0], q).reason).toBe('db');
    expect(searchMatch(rows[4], q).reason).toBe('label tier=db');
    expect(searchMatch(w('api', { namespace: 'db-tools' }), q).reason).toBe('namespace db-tools');
    expect(searchMatch(rows[0], parseTerms(['ns:shop'])).reason).toBeUndefined();
  });
  it('matches label filters on key=value', () => {
    expect(run(['label:tier=db'], rows)).toEqual(['cache']);
    expect(run(['label:job-name'], rows)).toEqual(['migrate']);
  });
});

describe('search at scale', () => {
  it('filters 10,000 workloads with several terms within budget', () => {
    const many = Array.from({ length: 10_000 }, (_, i) =>
      w(`svc-${i}`, {
        namespace: `team-${i % 40}`,
        podLabels: { app: `svc-${i}`, 'pod-template-hash': `${i}`, tier: i % 7 ? 'web' : 'db' },
      })
    );
    const q = parseTerms(['db', 'svc-99', 'ns:team-1, team-2', '-svc-9999']);
    const t0 = performance.now();
    const hits = many.filter(r => searchMatch(r, q).ok);
    expect(performance.now() - t0).toBeLessThan(500);
    expect(hits.length).toBeGreaterThan(0);
    expect(hits.every(h => ['team-1', 'team-2'].some(n => h.namespace.includes(n)))).toBe(true);
  });
});
