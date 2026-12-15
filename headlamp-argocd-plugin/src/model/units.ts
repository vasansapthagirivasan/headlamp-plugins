/**
 * Kubernetes quantities as the metrics API reports them ("250m", "1234567n", "64Mi"), and
 * compact formatting for tables. Pure: no Headlamp imports.
 */

/** CPU quantity → millicores. */
export function cpuMillis(q?: string): number {
  if (!q) return 0;
  const m = /^([0-9.]+)([numk]?)$/.exec(q.trim());
  if (!m) return 0;
  const v = parseFloat(m[1]);
  switch (m[2]) {
    case 'n':
      return v / 1e6;
    case 'u':
      return v / 1e3;
    case 'm':
      return v;
    case 'k':
      return v * 1e6;
    default:
      return v * 1000;
  }
}

const BIN: Record<string, number> = { Ki: 2 ** 10, Mi: 2 ** 20, Gi: 2 ** 30, Ti: 2 ** 40 };
const DEC: Record<string, number> = { k: 1e3, M: 1e6, G: 1e9, T: 1e12 };

/** Memory quantity → bytes. */
export function memBytes(q?: string): number {
  if (!q) return 0;
  const m = /^([0-9.]+)([KMGT]i|[kMGT])?$/.exec(q.trim());
  if (!m) return 0;
  const v = parseFloat(m[1]);
  if (!m[2]) return v;
  return v * (BIN[m[2]] || DEC[m[2]] || 1);
}

export function formatCpu(millis: number): string {
  if (millis < 1) return millis > 0 ? '<1m' : '0';
  // Whole cores carry their unit: "3.51" next to "7m" would not say it is cores.
  return millis >= 1000 ? `${(millis / 1000).toFixed(2)} cores` : `${Math.round(millis)}m`;
}

export function formatMem(bytes: number): string {
  if (bytes >= 2 ** 30) return `${(bytes / 2 ** 30).toFixed(1)}Gi`;
  if (bytes >= 2 ** 20) return `${Math.round(bytes / 2 ** 20)}Mi`;
  if (bytes >= 2 ** 10) return `${Math.round(bytes / 2 ** 10)}Ki`;
  return `${bytes}B`;
}

/** "3m", "5h", "2d" since an ISO timestamp. */
export function age(iso?: string, now = Date.now()): string {
  const t = iso ? Date.parse(iso) : NaN;
  if (Number.isNaN(t)) return '-';
  const s = Math.max(0, Math.floor((now - t) / 1000));
  if (s < 60) return `${s}s`;
  if (s < 3600) return `${Math.floor(s / 60)}m`;
  if (s < 86400) return `${Math.floor(s / 3600)}h`;
  return `${Math.floor(s / 86400)}d`;
}

export interface Resources {
  cpu: number;
  mem: number;
  cpuLimit: number;
  memLimit: number;
}

/** Summed container requests and limits of pods (millicores, bytes). */
export function podResources(
  pods: Array<{
    spec?: {
      containers?: Array<{
        resources?: {
          requests?: { cpu?: string; memory?: string };
          limits?: { cpu?: string; memory?: string };
        };
      }>;
    };
  }>
): Resources {
  const r: Resources = { cpu: 0, mem: 0, cpuLimit: 0, memLimit: 0 };
  for (const p of pods)
    for (const c of p.spec?.containers || []) {
      r.cpu += cpuMillis(c.resources?.requests?.cpu);
      r.mem += memBytes(c.resources?.requests?.memory);
      r.cpuLimit += cpuMillis(c.resources?.limits?.cpu);
      r.memLimit += memBytes(c.resources?.limits?.memory);
    }
  return r;
}

/** Right-sizing hint from usage against requests, or undefined when they fit. */
export function sizingHint(used: number, requested: number): string | undefined {
  if (!requested) return used ? 'no request set' : undefined;
  const ratio = used / requested;
  if (ratio > 1) return 'above request';
  if (ratio < 0.2) return 'request may be oversized';
  return undefined;
}
