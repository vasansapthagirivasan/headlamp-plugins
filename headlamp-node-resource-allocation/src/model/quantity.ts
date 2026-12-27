/**
 * Kubernetes resource.Quantity parsing and formatting.
 *
 * Internal units: CPU in millicores, memory in bytes. All parsers return null for
 * missing or malformed input so callers can tell "not set" apart from zero.
 */

const DECIMAL_SUFFIX: Record<string, number> = {
  n: 1e-9,
  u: 1e-6,
  m: 1e-3,
  '': 1,
  k: 1e3,
  M: 1e6,
  G: 1e9,
  T: 1e12,
  P: 1e15,
  E: 1e18,
};

/** Bytes in one GiB, for capacity labels ("16 vCPU · 64 GiB"). */
export const GIB = 1024 ** 3;

const BINARY_SUFFIX: Record<string, number> = {
  Ki: 1024,
  Mi: 1024 ** 2,
  Gi: 1024 ** 3,
  Ti: 1024 ** 4,
  Pi: 1024 ** 5,
  Ei: 1024 ** 6,
};

// number, then either a decimal exponent (1e3, 12E-2) or a unit suffix. "1E" is exa, "1E3" is 1000.
const QUANTITY_RE =
  /^([+-]?(?:\d+\.?\d*|\.\d+))(?:([eE][+-]?\d+)|(Ki|Mi|Gi|Ti|Pi|Ei|n|u|m|k|M|G|T|P|E))?$/;

/** Parses any Kubernetes quantity into its base-unit value (cores, bytes), or null. */
export function parseQuantity(input: string | number | null | undefined): number | null {
  if (input === null || input === undefined) return null;
  if (typeof input === 'number') return Number.isFinite(input) ? input : null;
  const match = QUANTITY_RE.exec(input.trim());
  if (!match) return null;
  const [, num, exponent, suffix] = match;
  const value = parseFloat(num);
  if (exponent) return value * Math.pow(10, parseInt(exponent.slice(1), 10));
  if (suffix && suffix in BINARY_SUFFIX) return value * BINARY_SUFFIX[suffix];
  return value * DECIMAL_SUFFIX[suffix ?? ''];
}

// Kubernetes rounds fractional results up; the epsilon stops 0.1*1000 style float noise from adding 1.
const roundUp = (n: number): number => Math.ceil(n - 1e-9) || 0; // `|| 0` turns -0 into 0

/** CPU quantity to millicores ("500m" -> 500, "2" -> 2000, "1500u" -> 2). */
export function parseCpuMilli(input: string | number | null | undefined): number | null {
  const cores = parseQuantity(input);
  return cores === null ? null : roundUp(cores * 1000);
}

/** Memory quantity to bytes ("256Mi" -> 268435456, "1G" -> 1e9). */
export function parseMemoryBytes(input: string | number | null | undefined): number | null {
  const bytes = parseQuantity(input);
  return bytes === null ? null : roundUp(bytes);
}

const NA = 'N/A';

/** "7,372m" below 10 cores, "12.5" cores above, so wide tables stay readable. */
export function formatCpu(milli: number | null | undefined): string {
  if (milli === null || milli === undefined) return NA;
  if (milli < 10_000) return `${Math.round(milli).toLocaleString('en-US')}m`;
  return `${(milli / 1000).toFixed(milli % 1000 === 0 ? 0 : 1)}`;
}

/** Bytes as MiB below 1 GiB, otherwise GiB (TiB from 1024 GiB). */
export function formatMemory(bytes: number | null | undefined): string {
  if (bytes === null || bytes === undefined) return NA;
  const mib = bytes / 1024 ** 2;
  if (mib < 1024) return `${Math.round(mib).toLocaleString('en-US')} MiB`;
  const gib = mib / 1024;
  if (gib < 1024) return `${gib.toFixed(gib < 10 ? 2 : 1)} GiB`;
  return `${(gib / 1024).toFixed(2)} TiB`;
}

/** Percentage of part/whole, or null when the whole is missing or zero. Never clamped. */
export function percent(
  part: number | null | undefined,
  whole: number | null | undefined
): number | null {
  if (part === null || part === undefined || !whole || whole <= 0) return null;
  return (part / whole) * 100;
}

export function formatPercent(pct: number | null): string {
  return pct === null ? NA : `${pct.toFixed(pct >= 100 ? 0 : 1)}%`;
}

/** Storage bytes (ephemeral storage, filesystems): same binary units as memory. */
export const formatBytes = formatMemory;
