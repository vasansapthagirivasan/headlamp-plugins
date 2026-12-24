/** Findings shared by every module: one severity scale and the same wording helpers. */

export type Severity = 'ok' | 'info' | 'warning' | 'error';

export interface Finding {
  severity: Severity;
  text: string;
  /** Module-specific category for grouping and filtering. */
  category?: string;
  /** Object the finding is about, as "Kind/namespace/name". */
  subject?: string;
}

/** Ordinal order, lowest first. */
const ORDER: Severity[] = ['ok', 'info', 'warning', 'error'];
export const SEVERITY_RANK = Object.fromEntries(ORDER.map((s, i) => [s, i])) as Record<
  Severity,
  number
>;

/** Highest severity of the list; "ok" when empty. */
export const worst = (items: Array<{ severity: Severity }>): Severity =>
  items.reduce<Severity>(
    (acc, f) => (SEVERITY_RANK[f.severity] > SEVERITY_RANK[acc] ? f.severity : acc),
    'ok'
  );

export const bySeverity = (a: { severity: Severity }, b: { severity: Severity }): number =>
  SEVERITY_RANK[b.severity] - SEVERITY_RANK[a.severity];

/** How many names are spelled out before "…". */
export const PREVIEW_NAMES = 3;

/** "a, b, c, …" for messages. */
export const preview = (names: string[], max = PREVIEW_NAMES): string =>
  `${names.slice(0, max).join(', ')}${names.length > max ? ', …' : ''}`;

export const plural = (n: number, one: string, many = `${one}s`): string =>
  `${n} ${n === 1 ? one : many}`;
