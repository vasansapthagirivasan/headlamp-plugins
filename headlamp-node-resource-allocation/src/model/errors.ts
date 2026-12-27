/** Maps API failures to the states the UI shows, so a 403 on one list never blanks the page. */

export type ApiFailureKind = 'forbidden' | 'unauthorized' | 'not-found' | 'unavailable' | 'other';

export function classifyApiError(err: unknown): ApiFailureKind {
  const e = err as { status?: number; message?: string } | null | undefined;
  const status = e?.status;
  if (status === 403) return 'forbidden';
  if (status === 401) return 'unauthorized';
  if (status === 404) return 'not-found';
  if (status === 503 || status === 502 || status === 504) return 'unavailable';
  const msg = (e?.message ?? '').toLowerCase();
  if (/forbidden|cannot list|is forbidden/.test(msg)) return 'forbidden';
  if (/not found|could not find the requested resource/.test(msg)) return 'not-found';
  return 'other';
}

/** Metrics API: 404 means metrics-server is not installed, 403 means RBAC; both -> "unavailable". */
export function metricsUnavailableReason(err: unknown): string | null {
  if (!err) return null;
  switch (classifyApiError(err)) {
    case 'forbidden':
      return 'No permission to read metrics.k8s.io (needs list on nodes and pods in metrics.k8s.io).';
    case 'not-found':
    case 'unavailable':
      return 'Metrics API unavailable. Is metrics-server installed and healthy?';
    default:
      return 'Could not read metrics.';
  }
}

/** Kubelet Summary API failures, worded for the storage columns. */
export function storageUnavailableReason(err: unknown): string {
  switch (classifyApiError(err)) {
    case 'forbidden':
      return 'No permission to read kubelet stats (needs get on nodes/proxy).';
    case 'not-found':
    case 'unavailable':
      return 'Kubelet stats endpoint unreachable through the API server.';
    default:
      return 'Could not read kubelet stats.';
  }
}
