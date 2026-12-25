/**
 * Helm storage records, decoded in the browser. A record (Secret type helm.sh/release.v1, or a
 * ConfigMap with the configmap driver) holds base64(gzip(JSON)) of the release: chart metadata,
 * the user's values ("config"), the chart's files and the rendered manifest.
 *
 * Only what the Release module shows is kept, before anything is cached or rendered:
 *   kept:    release name, namespace, revision, status, times, description, chart name /
 *            version / appVersion, and the rendered manifest's objects;
 *   dropped: "config" (values passed to Helm, which often hold credentials), the chart's
 *            templates, files, values and schema, and hooks;
 *   reduced: Secret objects in the manifest keep their key names and a fingerprint of each value
 *            (so a change is visible), never the value.
 */
import yaml from 'js-yaml';

export interface ManifestObject {
  apiVersion?: string;
  kind: string;
  name: string;
  namespace?: string;
  /** The object, with Secret values replaced by fingerprints. */
  obj: Record<string, unknown>;
}

export interface HelmRecord {
  name: string;
  namespace: string;
  revision: number;
  status?: string;
  description?: string;
  firstDeployed?: string;
  lastDeployed?: string;
  chart: { name?: string; version?: string; appVersion?: string; description?: string };
  objects: ManifestObject[];
}

const GZIP_ID1 = 0x1f;
const GZIP_ID2 = 0x8b;
const FNV_OFFSET = 0x811c9dc5;
const FNV_PRIME = 0x01000193;
const HEX = 16;
const FP_CHARS = 8;
const UNSIGNED = 0;

/** FNV-1a, enough to tell two values apart without revealing them. */
export function fingerprint(value: string): string {
  const h = [...value].reduce(
    (acc, ch) => Math.imul(acc ^ ch.charCodeAt(0), FNV_PRIME) >>> UNSIGNED,
    FNV_OFFSET
  );
  return `fp:${h.toString(HEX).padStart(FP_CHARS, '0')}`;
}

function bytesOf(b64: string): Uint8Array {
  const bin = atob(b64);
  return Uint8Array.from(bin, c => c.charCodeAt(0));
}

async function gunzip(bytes: Uint8Array): Promise<string> {
  const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'));
  return new Response(stream).text();
}

const SECRET_FIELDS = ['data', 'stringData'];

/** Replaces every Secret value with its fingerprint; other objects pass through. */
export function redact(obj: Record<string, unknown>): Record<string, unknown> {
  if (obj.kind !== 'Secret') return obj;
  const out: Record<string, unknown> = { ...obj };
  SECRET_FIELDS.forEach(f => {
    const values = obj[f];
    if (values && typeof values === 'object')
      out[f] = Object.fromEntries(
        Object.entries(values as Record<string, unknown>).map(([k, v]) => [
          k,
          fingerprint(String(v)),
        ])
      );
  });
  return out;
}

/** Rendered manifest (multi-document YAML) → redacted objects. */
export function manifestObjects(manifest: string | undefined): ManifestObject[] {
  if (!manifest) return [];
  const docs: unknown[] = [];
  try {
    yaml.loadAll(manifest, d => docs.push(d));
  } catch {
    return [];
  }
  return docs
    .filter((d): d is Record<string, unknown> => !!d && typeof d === 'object' && 'kind' in d)
    .map(d => {
      const meta = (d.metadata ?? {}) as { name?: string; namespace?: string };
      return {
        apiVersion: d.apiVersion as string | undefined,
        kind: String(d.kind),
        name: meta.name ?? '?',
        namespace: meta.namespace,
        obj: redact(d),
      };
    });
}

interface RawRelease {
  name?: string;
  namespace?: string;
  version?: number;
  info?: { status?: string; description?: string; first_deployed?: string; last_deployed?: string };
  chart?: {
    metadata?: { name?: string; version?: string; appVersion?: string; description?: string };
  };
  manifest?: string;
}

/**
 * Decodes a record's `release` field. `fromSecret`: Secret data is base64 once more than a
 * ConfigMap's. The raw JSON is reduced to HelmRecord inside this function.
 */
export async function decodeHelmRecord(field: string, fromSecret: boolean): Promise<HelmRecord> {
  const helmB64 = fromSecret ? atob(field) : field;
  const bytes = bytesOf(helmB64);
  const gz = bytes[0] === GZIP_ID1 && bytes[1] === GZIP_ID2;
  const text = gz ? await gunzip(bytes) : new TextDecoder().decode(bytes);
  const raw = JSON.parse(text) as RawRelease;
  const meta = raw.chart?.metadata ?? {};
  return {
    name: raw.name ?? '',
    namespace: raw.namespace ?? '',
    revision: raw.version ?? 0,
    status: raw.info?.status,
    description: raw.info?.description,
    firstDeployed: raw.info?.first_deployed,
    lastDeployed: raw.info?.last_deployed,
    chart: {
      name: meta.name,
      version: meta.version,
      appVersion: meta.appVersion,
      description: meta.description,
    },
    objects: manifestObjects(raw.manifest),
  };
}
