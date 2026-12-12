import { describe, expect, it } from 'vitest';
import { trackingApp } from './tracking';

describe('trackingApp', () => {
  it('reads the tracking annotation first', () => {
    expect(
      trackingApp({
        annotations: {
          'argocd.argoproj.io/tracking-id': 'guestbook:apps/Deployment:gb/guestbook-ui',
        },
        labels: { 'app.kubernetes.io/instance': 'other' },
      })
    ).toBe('guestbook');
    expect(
      trackingApp({
        annotations: { 'argocd.argoproj.io/tracking-id': 'team-a_web:/Service:web/web' },
      })
    ).toBe('web');
  });
  it('falls back to the instance label', () => {
    expect(trackingApp({ labels: { 'app.kubernetes.io/instance': 'guestbook' } })).toBe(
      'guestbook'
    );
    expect(trackingApp({})).toBeUndefined();
    expect(trackingApp(undefined)).toBeUndefined();
  });
});
