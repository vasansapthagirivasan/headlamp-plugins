/**
 * Software types and where a release's client and instance are read from, as typed in the plugin
 * settings. Pure: no Headlamp imports.
 *
 * One rule per line, the first match wins:
 *   Web shop = chart:web-shop ; client = values:global.client ; instance = values:instanceId
 *   Message queue = chart:mq-* ; client = label:tenant ; version = app
 *
 * Matches: chart:<name> (a trailing * matches a prefix), label:<key>[=<value>],
 * annotation:<key>[=<value>], name:<regular expression>, or * for anything.
 * Field references, the first non-empty wins: label:<key>, annotation:<key>, values:<dotted path>
 * (the release's inline values only), name, namespace, chart.
 */
import { ReleaseJson } from './types';

export type VersionFrom = 'chart' | 'app' | 'image';

type Match =
  | { by: 'any' }
  | { by: 'chart'; value: string; prefix: boolean }
  | { by: 'label' | 'annotation'; key: string; value?: string }
  | { by: 'name'; re: RegExp };

export interface Rule {
  software: string;
  match: Match;
  client?: string[];
  instance?: string[];
  version?: VersionFrom;
}

export const DEFAULT_CLIENT_FROM = ['label:client', 'label:tenant'];
export const DEFAULT_INSTANCE_FROM = ['name'];

const REF = /^(label|annotation|values):.+$|^(name|namespace|chart)$/;

/** "label:client, values:global.tenant" → its references; errors for unknown forms. */
export function parseRefs(text: string | undefined): { refs: string[]; errors: string[] } {
  const refs: string[] = [];
  const errors: string[] = [];
  for (const raw of (text || '').split(',')) {
    const ref = raw.trim();
    if (!ref) continue;
    if (REF.test(ref)) refs.push(ref);
    else
      errors.push(
        `"${ref}" is not label:<key>, annotation:<key>, values:<path>, name, namespace or chart`
      );
  }
  return { refs, errors };
}

function parseMatch(text: string): Match | string {
  const t = text.trim();
  if (t === '*') return { by: 'any' };
  const i = t.indexOf(':');
  const kind = i > 0 ? t.slice(0, i) : '';
  const rest = i > 0 ? t.slice(i + 1).trim() : '';
  if (!rest) return `"${t}" is not chart:, label:, annotation:, name: or *`;
  if (kind === 'chart')
    return rest.endsWith('*')
      ? { by: 'chart', value: rest.slice(0, -1), prefix: true }
      : { by: 'chart', value: rest, prefix: false };
  if (kind === 'label' || kind === 'annotation') {
    const eq = rest.indexOf('=');
    return eq > 0
      ? { by: kind, key: rest.slice(0, eq).trim(), value: rest.slice(eq + 1).trim() }
      : { by: kind, key: rest };
  }
  if (kind === 'name') {
    try {
      return { by: 'name', re: new RegExp(rest) };
    } catch {
      return `"${rest}" is not a valid regular expression`;
    }
  }
  return `"${t}" is not chart:, label:, annotation:, name: or *`;
}

export function parseRules(text: string | undefined): { rules: Rule[]; errors: string[] } {
  const rules: Rule[] = [];
  const errors: string[] = [];
  for (const raw of (text || '').split('\n')) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const [head, ...options] = line.split(';');
    const eq = head.indexOf('=');
    if (eq <= 0) {
      errors.push(`"${line}": expected "<software> = <match> ; client = … ; instance = …"`);
      continue;
    }
    const software = head.slice(0, eq).trim();
    const match = parseMatch(head.slice(eq + 1));
    if (typeof match === 'string') {
      errors.push(`"${line}": ${match}`);
      continue;
    }
    const rule: Rule = { software, match };
    let bad = false;
    for (const opt of options) {
      const oeq = opt.indexOf('=');
      const key = (oeq > 0 ? opt.slice(0, oeq) : opt).trim();
      const value = oeq > 0 ? opt.slice(oeq + 1).trim() : '';
      if (!key) continue;
      if (key === 'client' || key === 'instance') {
        const { refs, errors: e } = parseRefs(value);
        errors.push(...e.map(m => `"${line}": ${m}`));
        rule[key] = refs;
      } else if (key === 'version' && ['chart', 'app', 'image'].includes(value)) {
        rule.version = value as VersionFrom;
      } else {
        errors.push(`"${line}": unknown option "${opt.trim()}" (client, instance or version)`);
        bad = true;
      }
    }
    if (!bad) rules.push(rule);
  }
  return { rules, errors };
}

function matches(m: Match, r: ReleaseJson, chart: string | undefined): boolean {
  switch (m.by) {
    case 'any':
      return true;
    case 'chart':
      return !!chart && (m.prefix ? chart.startsWith(m.value) : chart === m.value);
    case 'label':
    case 'annotation': {
      const v = (m.by === 'label' ? r.metadata.labels : r.metadata.annotations)?.[m.key];
      return v !== undefined && (m.value === undefined || v === m.value);
    }
    case 'name':
      return m.re.test(r.metadata.name);
  }
}

export const ruleFor = (rules: Rule[], r: ReleaseJson, chart: string | undefined) =>
  rules.find(rule => matches(rule.match, r, chart));

/** A scalar at a dotted path of the release's inline values; nothing else is read. */
function valueAt(values: unknown, path: string): string | undefined {
  let cur: unknown = values;
  for (const part of path.split('.')) {
    if (!cur || typeof cur !== 'object' || Array.isArray(cur)) return undefined;
    cur = (cur as Record<string, unknown>)[part];
  }
  return typeof cur === 'string' || typeof cur === 'number' || typeof cur === 'boolean'
    ? String(cur)
    : undefined;
}

/** The first non-empty of the references, and the reference it came from. */
export function readField(
  r: ReleaseJson,
  refs: string[],
  chart: string | undefined
): { value: string; from: string } | undefined {
  for (const ref of refs) {
    const i = ref.indexOf(':');
    const kind = i > 0 ? ref.slice(0, i) : ref;
    const key = i > 0 ? ref.slice(i + 1) : '';
    let v: string | undefined;
    if (kind === 'label') v = r.metadata.labels?.[key];
    else if (kind === 'annotation') v = r.metadata.annotations?.[key];
    else if (kind === 'values') v = valueAt(r.spec?.values, key);
    else if (kind === 'name') v = r.metadata.name;
    else if (kind === 'namespace') v = r.metadata.namespace;
    else if (kind === 'chart') v = chart;
    if (v && v.trim()) return { value: v.trim(), from: ref };
  }
  return undefined;
}
