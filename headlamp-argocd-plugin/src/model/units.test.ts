import { describe, expect, it } from 'vitest';
import { age, cpuMillis, formatCpu, formatMem, memBytes, podResources, sizingHint } from './units';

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
    expect(formatCpu(1500)).toBe('1.50 cores');
    expect(formatMem(8 * 2 ** 20)).toBe('8Mi');
    expect(formatMem(3 * 2 ** 30)).toBe('3.0Gi');
    expect(age('2026-01-01T00:00:00Z', Date.parse('2026-01-01T02:30:00Z'))).toBe('2h');
    expect(age(undefined)).toBe('-');
    expect(age('not a date')).toBe('-');
  });
});

describe('requests', () => {
  it('sums container requests and limits', () => {
    const pod = {
      spec: {
        containers: [
          { resources: { requests: { cpu: '250m', memory: '64Mi' }, limits: { cpu: '1' } } },
          { resources: { requests: { cpu: '0.5' } } },
        ],
      },
    };
    expect(podResources([pod, pod])).toEqual({
      cpu: 1500,
      mem: 2 * 64 * 1024 * 1024,
      cpuLimit: 2000,
      memLimit: 0,
    });
  });
  it('hints at sizing', () => {
    expect(sizingHint(50, 1000)).toBe('request may be oversized');
    expect(sizingHint(1200, 1000)).toBe('above request');
    expect(sizingHint(500, 1000)).toBeUndefined();
    expect(sizingHint(10, 0)).toBe('no request set');
  });
});
