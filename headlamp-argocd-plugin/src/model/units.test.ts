import { describe, expect, it } from 'vitest';
import { age, cpuMillis, formatCpu, formatMem, memBytes } from './units';

describe('units', () => {
  it('parses CPU', () => {
    expect(cpuMillis('250m')).toBe(250);
    expect(cpuMillis('1234567n')).toBeCloseTo(1.234567);
    expect(cpuMillis('2')).toBe(2000);
    expect(cpuMillis(undefined)).toBe(0);
  });
  it('parses memory', () => {
    expect(memBytes('8Mi')).toBe(8 * 2 ** 20);
    expect(memBytes('8192Ki')).toBe(8 * 2 ** 20);
    expect(memBytes('1G')).toBe(1e9);
    expect(memBytes('100')).toBe(100);
  });
  it('formats', () => {
    expect(formatCpu(0.4)).toBe('<1m');
    expect(formatCpu(12.4)).toBe('12m');
    expect(formatCpu(1500)).toBe('1.50');
    expect(formatMem(8 * 2 ** 20)).toBe('8Mi');
    expect(formatMem(3 * 2 ** 30)).toBe('3.0Gi');
    expect(age('2026-01-01T00:00:00Z', Date.parse('2026-01-01T02:30:00Z'))).toBe('2h');
    expect(age(undefined)).toBe('-');
  });
});
