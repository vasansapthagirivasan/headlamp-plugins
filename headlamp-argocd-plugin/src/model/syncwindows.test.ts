import { describe, expect, it } from 'vitest';
import { activeUntil, nextOpening, parseCron, parseDuration, windowState } from './syncwindows';
import { ApplicationJson } from './types';

const app: ApplicationJson = {
  metadata: { name: 'web', namespace: 'argocd' },
  spec: { destination: { server: 'https://kubernetes.default.svc', namespace: 'shop' } },
};
// Monday 2026-01-05 10:30 UTC
const now = Date.parse('2026-01-05T10:30:00Z');

describe('parsing', () => {
  it('reads Go durations and cron fields', () => {
    expect(parseDuration('1h30m')).toBe(5400e3);
    expect(parseDuration('10m')).toBe(600e3);
    expect(parseDuration('bad')).toBe(0);
    expect(parseCron('*/15 9-17 * * mon-fri')?.minute.has(45)).toBe(true);
    expect(parseCron('0 22 * * *')?.hour.has(22)).toBe(true);
    expect(parseCron('nope')).toBeNull();
  });
});

describe('windows', () => {
  const daily10 = { kind: 'deny', schedule: '0 10 * * *', duration: '1h', applications: ['*'] };
  it('finds an open window and its end', () => {
    expect(activeUntil(daily10, now)).toBe(Date.parse('2026-01-05T11:00:00Z'));
    expect(activeUntil(daily10, Date.parse('2026-01-05T11:30:00Z'))).toBeNull();
    expect(nextOpening(daily10, Date.parse('2026-01-05T11:30:00Z'))).toBe(
      Date.parse('2026-01-06T10:00:00Z')
    );
  });
  it('honours time zones', () => {
    // 10:30 UTC is 11:30 in Berlin (winter), so a 11:00 Berlin window is open.
    const w = { ...daily10, schedule: '0 11 * * *', timeZone: 'Europe/Berlin' };
    expect(activeUntil(w, now)).not.toBeNull();
  });
  it('blocks under an active deny window, manual too unless allowed', () => {
    const s = windowState([daily10], app, now);
    expect(s).toMatchObject({ autoBlocked: true, manualBlocked: true });
    expect(windowState([{ ...daily10, manualSync: true }], app, now).manualBlocked).toBe(false);
  });
  it('blocks outside allow windows and says when the next opens', () => {
    const night = { kind: 'allow', schedule: '0 22 * * *', duration: '2h', namespaces: ['shop'] };
    const s = windowState([night], app, now);
    expect(s.autoBlocked).toBe(true);
    expect(s.until).toBe(Date.parse('2026-01-05T22:00:00Z'));
    expect(windowState([night], app, Date.parse('2026-01-05T23:00:00Z')).autoBlocked).toBe(false);
  });
  it('ignores windows for other applications', () => {
    const other = { ...daily10, applications: ['api-*'] };
    expect(windowState([other], app, now).autoBlocked).toBe(false);
  });
});
