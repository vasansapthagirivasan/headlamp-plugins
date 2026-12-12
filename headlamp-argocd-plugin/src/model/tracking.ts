/**
 * Reads which Argo CD application deployed an object. Argo CD records it either in the
 * `argocd.argoproj.io/tracking-id` annotation ("<app>:<group>/<kind>:<namespace>/<name>",
 * the default since Argo CD 3.0) or in the `app.kubernetes.io/instance` label (older default).
 */
export const TRACKING_ANNOTATION = 'argocd.argoproj.io/tracking-id';
export const INSTANCE_LABEL = 'app.kubernetes.io/instance';

export function trackingApp(
  metadata?: { annotations?: Record<string, string>; labels?: Record<string, string> } | null
): string | undefined {
  const id = metadata?.annotations?.[TRACKING_ANNOTATION];
  if (id) {
    const app = id.split(':')[0];
    // With applications in any namespace the app part is "<namespace>_<name>".
    return app.includes('_') ? app.split('_').pop() : app;
  }
  return metadata?.labels?.[INSTANCE_LABEL] || undefined;
}
