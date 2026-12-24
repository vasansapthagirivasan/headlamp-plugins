import { describe, expect, it } from 'vitest';
import { classifyApiError, metricsUnavailableReason } from './errors';

describe('API permission errors', () => {
  it('classifies by HTTP status', () => {
    expect(classifyApiError({ status: 403 })).toBe('forbidden');
    expect(classifyApiError({ status: 401 })).toBe('unauthorized');
    expect(classifyApiError({ status: 404 })).toBe('not-found');
    expect(classifyApiError({ status: 503 })).toBe('unavailable');
  });
  it('falls back to message text when there is no status', () => {
    expect(
      classifyApiError(new Error('pods is forbidden: User "x" cannot list resource "pods"'))
    ).toBe('forbidden');
    expect(classifyApiError(new Error('the server could not find the requested resource'))).toBe(
      'not-found'
    );
    expect(classifyApiError(new Error('boom'))).toBe('other');
    expect(classifyApiError(null)).toBe('other');
  });
  it('explains metrics problems without reporting zero usage', () => {
    expect(metricsUnavailableReason(null)).toBeNull();
    expect(metricsUnavailableReason({ status: 403 })).toMatch(/permission/);
    expect(metricsUnavailableReason({ status: 404 })).toMatch(/metrics-server/);
  });
});
