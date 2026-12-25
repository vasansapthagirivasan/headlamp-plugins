/**
 * Container image intelligence: what the spec asks for (registry, repository, tag, digest, pull
 * policy) next to what the kubelet reports it runs (status.imageID). Everything is parsed from
 * the reference strings; no registry is contacted, so a tag's current digest is never claimed.
 */

export const DEFAULT_REGISTRY = 'docker.io';
const LIBRARY = 'library';
const LATEST = 'latest';
const DIGEST_SEP = '@';
const PULLABLE_PREFIX = 'docker-pullable://';
const SHA_PREFIX = 'sha256:';

export interface ImageRef {
  /** The reference as written in the spec. */
  raw: string;
  registry: string;
  /** True when the reference names no registry and Docker Hub is implied. */
  registryImplicit: boolean;
  repository: string;
  /** Tag as written; "latest" when absent and no digest pins the image. */
  tag: string;
  tagImplicit: boolean;
  /** Digest in the spec ("sha256:…"), when the image is pinned. */
  specDigest?: string;
}

/** Docker reference grammar: the first part is a registry only if it looks like a host. */
const isHost = (part: string) => part.includes('.') || part.includes(':') || part === 'localhost';

export function parseImage(raw: string): ImageRef {
  const [ref, digest] = raw.split(DIGEST_SEP);
  const parts = ref.split('/');
  const hasRegistry = parts.length > 1 && isHost(parts[0]);
  const registry = hasRegistry ? parts[0] : DEFAULT_REGISTRY;
  const rest = hasRegistry ? parts.slice(1) : parts;
  const last = rest[rest.length - 1] ?? '';
  const colon = last.indexOf(':');
  const name = colon >= 0 ? last.slice(0, colon) : last;
  const tag = colon >= 0 ? last.slice(colon + 1) : '';
  const path = [...rest.slice(0, -1), name];
  const repository = !hasRegistry && path.length === 1 ? `${LIBRARY}/${path[0]}` : path.join('/');
  return {
    raw,
    registry,
    registryImplicit: !hasRegistry,
    repository,
    tag: tag || (digest ? '' : LATEST),
    tagImplicit: !tag,
    specDigest: digest,
  };
}

export interface RunningImage {
  /** Repository digest the runtime resolved ("sha256:…"), when status.imageID carries one. */
  digest?: string;
  /** status.imageID as reported. */
  imageID?: string;
  /** status.imageID is only a local image (config) ID, not a registry digest. */
  localIdOnly: boolean;
}

export function runningImage(imageID: string | undefined): RunningImage {
  if (!imageID) return { localIdOnly: false };
  const clean = imageID.startsWith(PULLABLE_PREFIX)
    ? imageID.slice(PULLABLE_PREFIX.length)
    : imageID;
  const at = clean.indexOf(DIGEST_SEP);
  if (at >= 0) return { digest: clean.slice(at + 1), imageID, localIdOnly: false };
  return { imageID, localIdOnly: clean.startsWith(SHA_PREFIX) };
}

export type PullPolicySource = 'spec' | 'default';

export interface ImageIntel extends ImageRef {
  pullPolicy: string;
  pullPolicySource: PullPolicySource;
  running: RunningImage;
  /** The status reports another image than the spec asks for (rare: an update not applied yet). */
  statusImage?: string;
  /** The tag can point to another image tomorrow: no digest pins it. */
  mutable: boolean;
  /** The spec pins a digest and the runtime reports a different one. */
  digestMismatch: boolean;
}

/** Kubernetes' defaulting: Always for :latest or no tag, else IfNotPresent. */
export function defaultPullPolicy(ref: ImageRef): string {
  if (ref.specDigest) return 'IfNotPresent';
  return ref.tag === LATEST ? 'Always' : 'IfNotPresent';
}

export function imageIntel(
  image: string,
  pullPolicy: string | undefined,
  statusImage?: string,
  imageID?: string
): ImageIntel {
  const ref = parseImage(image);
  const running = runningImage(imageID);
  const differs = !!statusImage && statusImage !== image && !statusImage.endsWith(`/${image}`);
  return {
    ...ref,
    pullPolicy: pullPolicy ?? defaultPullPolicy(ref),
    pullPolicySource: pullPolicy ? 'spec' : 'default',
    running,
    statusImage: differs ? statusImage : undefined,
    mutable: !ref.specDigest,
    digestMismatch: !!ref.specDigest && !!running.digest && running.digest !== ref.specDigest,
  };
}

const SHORT_DIGEST = 19;

/** "sha256:0123456789ab…" */
export const shortDigest = (d: string | undefined): string =>
  d ? `${d.slice(0, SHORT_DIGEST)}…` : '—';
