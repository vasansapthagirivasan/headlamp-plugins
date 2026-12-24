import { describe, expect, it } from 'vitest';
import {
  formatCpu,
  formatMemory,
  formatPercent,
  parseCpuMilli,
  parseMemoryBytes,
  parseQuantity,
  percent,
} from './quantity';

describe('CPU quantity conversion', () => {
  it.each([
    ['500m', 500],
    ['1', 1000],
    ['2', 2000],
    ['0.5', 500],
    ['1.5', 1500],
    ['100n', 1], // sub-milli rounds up like Kubernetes
    ['1500u', 2],
    ['0.1', 100], // float noise must not give 101
    ['1e3', 1_000_000],
    ['0', 0],
  ])('%s -> %i millicores', (input, expected) => {
    expect(parseCpuMilli(input)).toBe(expected);
  });
  it('returns null (not 0) for missing or malformed input', () => {
    expect(parseCpuMilli(undefined)).toBeNull();
    expect(parseCpuMilli(null)).toBeNull();
    expect(parseCpuMilli('')).toBeNull();
    expect(parseCpuMilli('abc')).toBeNull();
    expect(parseCpuMilli('5 cores')).toBeNull();
  });
});

describe('memory quantity conversion', () => {
  it.each([
    ['256Mi', 256 * 1024 ** 2],
    ['1Gi', 1024 ** 3],
    ['1G', 1e9],
    ['128974848', 128974848],
    ['129e6', 129e6],
    ['129M', 129e6],
    ['1.5Gi', 1.5 * 1024 ** 3],
    ['100Ki', 102400],
    ['2Ti', 2 * 1024 ** 4],
    ['1500m', 2], // 1.5 bytes rounds up
  ])('%s -> %i bytes', (input, expected) => {
    expect(parseMemoryBytes(input)).toBe(expected);
  });
  it('distinguishes exa (E) from exponent notation', () => {
    expect(parseQuantity('1E')).toBe(1e18);
    expect(parseQuantity('1E3')).toBe(1000);
  });
  it('is null for garbage', () => {
    expect(parseMemoryBytes('12 GiB')).toBeNull();
    expect(parseMemoryBytes(undefined)).toBeNull();
  });
});

describe('percent and formatting', () => {
  it('computes requests/allocatable and does not clamp above 100', () => {
    expect(percent(3800, 7600)).toBe(50);
    expect(percent(8000, 7600)).toBeCloseTo(105.26, 1);
  });
  it('is null with no or zero allocatable', () => {
    expect(percent(100, 0)).toBeNull();
    expect(percent(100, null)).toBeNull();
    expect(percent(null, 100)).toBeNull();
  });
  it('formats N/A for missing values', () => {
    expect(formatCpu(null)).toBe('N/A');
    expect(formatMemory(undefined)).toBe('N/A');
    expect(formatPercent(null)).toBe('N/A');
  });
  it('formats CPU and memory in readable units', () => {
    expect(formatCpu(500)).toBe('500m');
    expect(formatCpu(7372)).toBe('7,372m');
    expect(formatCpu(12500)).toBe('12.5');
    expect(formatMemory(256 * 1024 ** 2)).toBe('256 MiB');
    expect(formatMemory(4 * 1024 ** 3)).toBe('4.00 GiB');
    expect(formatMemory(2 * 1024 ** 4)).toBe('2.00 TiB');
    expect(formatPercent(97.234)).toBe('97.2%');
    expect(formatPercent(105.4)).toBe('105%');
  });
});
