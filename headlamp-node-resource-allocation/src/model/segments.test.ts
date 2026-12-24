/* eslint-disable no-magic-numbers -- test fixtures are literal quantities */
import { describe, expect, it } from 'vitest';
import { allocationSegments } from './segments';

describe('allocationSegments', () => {
  it('splits used, reserved-idle and free without treating idle requests as free', () => {
    const s = allocationSegments(1000, 600, 200);
    expect(s.used).toBeCloseTo(20);
    expect(s.idle).toBeCloseTo(40);
    expect(s.free).toBeCloseTo(40);
    expect(s.excess).toBe(0);
    expect(s.freePct).toBeCloseTo(40);
    expect(s.trackEnd).toBe(100);
  });
  it('shows usage above the request separately', () => {
    const s = allocationSegments(1000, 200, 500);
    expect(s.used).toBeCloseTo(20);
    expect(s.idle).toBe(0);
    expect(s.excess).toBeCloseTo(30);
    expect(s.free).toBeCloseTo(50);
    // Schedulable headroom is still allocatable - requests: excess usage is not reserved.
    expect(s.freePct).toBeCloseTo(80);
  });
  it('grows the scale when requests overcommit and marks 100%', () => {
    const s = allocationSegments(1000, 1250, null);
    expect(s.idle).toBeCloseTo(100);
    expect(s.trackEnd).toBeCloseTo(80);
    expect(s.requestPct).toBeCloseTo(125);
    expect(s.freePct).toBe(0);
  });
  it('never treats missing metrics as zero usage', () => {
    const s = allocationSegments(1000, 400, null);
    expect(s.usageKnown).toBe(false);
    expect(s.usedPct).toBeNull();
    expect(s.idle).toBeCloseTo(40);
  });
  it('returns an empty bar without allocatable', () => {
    expect(allocationSegments(null, 100, 10).requestPct).toBeNull();
  });
});
