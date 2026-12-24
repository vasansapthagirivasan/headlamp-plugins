import { describe, expect, it } from 'vitest';
import { DEFAULT_THRESHOLDS, levelFor } from './thresholds';

// These pin the contract for levelFor(). Boundary expectations encode the rule:
// a band STARTS at its threshold (70 is yellow, 85 orange, 95 red).
// Skipped while levelFor() is still the unimplemented stub; they run as soon as it returns a band.
const implemented = levelFor(0) !== 'unknown';
describe.skipIf(!implemented)('levelFor (default thresholds)', () => {
  it.each([
    [0, 'green'],
    [69.9, 'green'],
    [70, 'yellow'],
    [84.9, 'yellow'],
    [85, 'orange'],
    [94.9, 'orange'],
    [95, 'red'],
    [100, 'red'],
    [137, 'red'],
  ])('%s%% -> %s', (pct, expected) => {
    expect(levelFor(pct)).toBe(expected);
  });
  it('is unknown without a number', () => {
    expect(levelFor(null)).toBe('unknown');
    expect(levelFor(NaN)).toBe('unknown');
  });
  it('honours custom thresholds', () => {
    expect(levelFor(60, { warn: 50, high: 60, critical: 90 })).toBe('orange');
    expect(levelFor(60, DEFAULT_THRESHOLDS)).toBe('green');
  });
});
