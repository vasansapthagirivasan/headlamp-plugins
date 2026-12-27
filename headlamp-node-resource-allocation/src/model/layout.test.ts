/* eslint-disable no-magic-numbers -- test fixtures are literal widths */
import { describe, expect, it } from 'vitest';
import { cardColumns, twoColumns } from '../components/responsive';

describe('twoColumns', () => {
  it('puts the side column next to the main one only when both fit', () => {
    expect(twoColumns(1400, 760, 420, 16)).toBe('minmax(0, 1fr) 420px');
    expect(twoColumns(1195, 760, 420, 16)).toBe('minmax(0, 1fr)');
    expect(twoColumns(0, 760, 420, 16)).toBe('minmax(0, 1fr)');
  });
});

describe('cardColumns', () => {
  it('uses 5, 3, 2 or 1 columns by measured width', () => {
    expect(cardColumns(1535)).toBe(5);
    expect(cardColumns(1215)).toBe(3);
    expect(cardColumns(700)).toBe(2);
    expect(cardColumns(330)).toBe(1);
    expect(cardColumns(0)).toBe(1);
  });
});
