/**
 * Argo CD sync windows: whether an AppProject's windows block syncing an application right now,
 * and until when. Cron schedules ("min hour day-of-month month day-of-week", optionally in a time
 * zone) and Go durations ("1h30m") are evaluated here, without argocd-server.
 * Pure: no Headlamp imports.
 */
import { globMatch } from './newapp';
import { ApplicationJson, SyncWindow } from './types';

/** Go duration ("90m", "1h30m", "24h") in milliseconds; 0 when invalid. */
export function parseDuration(d?: string): number {
  if (!d) return 0;
  const units: Record<string, number> = { h: 3600e3, m: 60e3, s: 1e3, ms: 1 };
  let total = 0;
  let rest = d.trim();
  while (rest) {
    const m = /^(\d+(?:\.\d+)?)(ms|h|m|s)/.exec(rest);
    if (!m) return 0;
    total += parseFloat(m[1]) * units[m[2]];
    rest = rest.slice(m[0].length);
  }
  return total;
}

const NAMES: Record<string, number> = {
  jan: 1,
  feb: 2,
  mar: 3,
  apr: 4,
  may: 5,
  jun: 6,
  jul: 7,
  aug: 8,
  sep: 9,
  oct: 10,
  nov: 11,
  dec: 12,
  sun: 0,
  mon: 1,
  tue: 2,
  wed: 3,
  thu: 4,
  fri: 5,
  sat: 6,
};

/** Values one cron field allows ("*", "5", "1-5", "*\/15", "mon-fri", "1,3"); null when invalid. */
function field(spec: string, min: number, max: number): Set<number> | null {
  const out = new Set<number>();
  const num = (x: string) => (x.toLowerCase() in NAMES ? NAMES[x.toLowerCase()] : Number(x));
  for (const part of spec.split(',')) {
    const [range, stepS] = part.split('/');
    const step = stepS ? Number(stepS) : 1;
    let lo: number;
    let hi: number;
    if (range === '*') [lo, hi] = [min, max];
    else if (range.includes('-')) [lo, hi] = range.split('-').map(num) as [number, number];
    else {
      lo = num(range);
      hi = stepS ? max : lo;
    }
    if (![lo, hi, step].every(Number.isFinite) || step < 1) return null;
    for (let v = lo; v <= hi; v += step) out.add(v === 7 && max === 6 ? 0 : v);
  }
  return out;
}

export interface Cron {
  minute: Set<number>;
  hour: Set<number>;
  dom: Set<number>;
  month: Set<number>;
  dow: Set<number>;
  domAny: boolean;
  dowAny: boolean;
}

export function parseCron(schedule?: string): Cron | null {
  const parts = (schedule || '').trim().split(/\s+/);
  if (parts.length !== 5) return null;
  const [mi, h, dom, mo, dow] = parts;
  const f = [
    field(mi, 0, 59),
    field(h, 0, 23),
    field(dom, 1, 31),
    field(mo, 1, 12),
    field(dow, 0, 6),
  ];
  if (f.some(x => !x)) return null;
  return {
    minute: f[0]!,
    hour: f[1]!,
    dom: f[2]!,
    month: f[3]!,
    dow: f[4]!,
    domAny: dom === '*',
    dowAny: dow === '*',
  };
}

const formatters = new Map<string, Intl.DateTimeFormat>();

function formatter(timeZone: string): Intl.DateTimeFormat {
  let f = formatters.get(timeZone);
  if (!f) {
    try {
      f = new Intl.DateTimeFormat('en-US', {
        timeZone,
        hourCycle: 'h23',
        minute: 'numeric',
        hour: 'numeric',
        day: 'numeric',
        month: 'numeric',
        weekday: 'short',
      });
    } catch {
      // Unknown zone: Argo CD rejects the window; evaluate it in UTC rather than fail.
      f = formatter('UTC');
    }
    formatters.set(timeZone, f);
  }
  return f;
}

/** Calendar parts of a time in a time zone (UTC when none). */
function partsIn(t: number, timeZone?: string) {
  const fmt = formatter(timeZone || 'UTC');
  const p: Record<string, string> = {};
  for (const x of fmt.formatToParts(new Date(t))) p[x.type] = x.value;
  return {
    minute: Number(p.minute),
    hour: Number(p.hour) % 24,
    dom: Number(p.day),
    month: Number(p.month),
    dow: NAMES[(p.weekday || '').toLowerCase().slice(0, 3)],
  };
}

/** Whether the cron fires in the minute that contains t. */
export function cronMatches(c: Cron, t: number, timeZone?: string): boolean {
  const p = partsIn(t, timeZone);
  if (!c.minute.has(p.minute) || !c.hour.has(p.hour) || !c.month.has(p.month)) return false;
  // Standard cron: with both day fields restricted, either may match.
  const domOk = c.dom.has(p.dom);
  const dowOk = c.dow.has(p.dow);
  if (!c.domAny && !c.dowAny) return domOk || dowOk;
  return domOk && dowOk;
}

const MINUTE = 60e3;
const LOOKAHEAD = 8 * 24 * 60; // minutes

/** End of the window's current opening, or null when it is closed at `now`. */
export function activeUntil(w: SyncWindow, now: number): number | null {
  const cron = parseCron(w.schedule);
  const dur = parseDuration(w.duration);
  if (!cron || !dur) return null;
  const start = Math.floor(now / MINUTE) * MINUTE;
  const back = Math.min(Math.ceil(dur / MINUTE), LOOKAHEAD * 4);
  for (let i = 0; i <= back; i++) {
    const t = start - i * MINUTE;
    if (cronMatches(cron, t, w.timeZone) && now < t + dur) return t + dur;
  }
  return null;
}

/** Next time the window opens after `now` (within about a week), or null. */
export function nextOpening(w: SyncWindow, now: number): number | null {
  const cron = parseCron(w.schedule);
  if (!cron) return null;
  const start = Math.floor(now / MINUTE) * MINUTE;
  for (let i = 1; i <= LOOKAHEAD; i++) {
    const t = start + i * MINUTE;
    if (cronMatches(cron, t, w.timeZone)) return t;
  }
  return null;
}

/** Whether the window applies to the application (by name, destination namespace or cluster). */
export function windowMatches(w: SyncWindow, app: ApplicationJson): boolean {
  const d = app.spec?.destination;
  const any = (list: string[] | undefined, v?: string) =>
    !!v && (list || []).some(p => globMatch(p, v));
  return (
    any(w.applications, app.metadata.name) ||
    any(w.namespaces, d?.namespace) ||
    any(w.clusters, d?.server) ||
    any(w.clusters, d?.name)
  );
}

export interface WindowState {
  /** Automated syncs are blocked now. */
  autoBlocked: boolean;
  /** Manual syncs are blocked now. */
  manualBlocked: boolean;
  /** Short explanation, with until / from when. */
  message?: string;
  /** When the block ends, if known. */
  until?: number;
  /** Matching windows, for listing. */
  windows: SyncWindow[];
}

/**
 * Sync window state as Argo CD decides it: an active deny window blocks (manual syncs too unless
 * every active deny allows them); when allow windows exist, syncs are only allowed while one is
 * open (manual syncs too unless one of them allows manual syncs).
 */
export function windowState(
  windows: SyncWindow[] | undefined,
  app: ApplicationJson,
  now = Date.now()
): WindowState {
  const mine = (windows || []).filter(w => windowMatches(w, app));
  const allows = mine.filter(w => w.kind === 'allow');
  const denies = mine.filter(w => w.kind === 'deny');
  const activeDeny = denies
    .map(w => ({ w, until: activeUntil(w, now) }))
    .filter(x => x.until !== null);
  const activeAllow = allows.some(w => activeUntil(w, now) !== null);
  if (activeDeny.length) {
    const until = Math.max(...activeDeny.map(x => x.until!));
    const manualOk = activeDeny.every(x => x.w.manualSync);
    return {
      autoBlocked: true,
      manualBlocked: !manualOk,
      until,
      message: `A deny sync window is active${manualOk ? ' (manual syncs allowed)' : ''}`,
      windows: mine,
    };
  }
  if (allows.length && !activeAllow) {
    const opens = allows.map(w => nextOpening(w, now)).filter((t): t is number => t !== null);
    const manualOk = allows.some(w => w.manualSync);
    return {
      autoBlocked: true,
      manualBlocked: !manualOk,
      until: opens.length ? Math.min(...opens) : undefined,
      message: `Outside the allowed sync windows${manualOk ? ' (manual syncs allowed)' : ''}`,
      windows: mine,
    };
  }
  return { autoBlocked: false, manualBlocked: false, windows: mine };
}
