/** Request-utilisation warning bands. Applied to REQUEST percentages only, never to actual usage. */

export type Level = 'green' | 'yellow' | 'orange' | 'red' | 'unknown';

export interface Thresholds {
  /** Start of yellow. */
  warn: number;
  /** Start of orange. */
  high: number;
  /** Start of red. */
  critical: number;
}

export const DEFAULT_THRESHOLDS: Thresholds = { warn: 70, high: 85, critical: 95 };

export const LEVEL_COLOR: Record<Level, string> = {
  green: '#3B9D5D',
  yellow: '#D9A400',
  orange: '#E8772E',
  red: '#D64545',
  unknown: '#8A8F98',
};

/**
 * Maps a request percentage to a warning level.
 *
 * TODO(human): implement. Return 'unknown' for null/NaN. The spec bands are
 * <70 green, 70-85 yellow, 85-95 orange, >95 red, but it does not say which side of each
 * boundary 70, 85 and 95 fall on. Pick one rule and apply it consistently.
 */
export function levelFor(pct: number | null, thresholds: Thresholds = DEFAULT_THRESHOLDS): Level {
  void pct;
  void thresholds;
  return 'unknown';
}
