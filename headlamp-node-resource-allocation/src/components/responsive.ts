/**
 * Layout from MEASURED width, not viewport breakpoints: Headlamp's sidebar and the browser zoom
 * take space a media query cannot see. Same hook as the Platform Engineering Toolkit plugin.
 */
import { useCallback, useRef, useState } from 'react';

/** Callback ref + the element's current content width in px (0 until measured). */
export function useElementWidth<T extends HTMLElement>(): [(el: T | null) => void, number] {
  const [width, setWidth] = useState(0);
  const observer = useRef<ResizeObserver | null>(null);
  const ref = useCallback((el: T | null) => {
    observer.current?.disconnect();
    observer.current = null;
    if (!el) return;
    setWidth(Math.round(el.getBoundingClientRect().width));
    if (typeof ResizeObserver === 'undefined') return;
    observer.current = new ResizeObserver(entries =>
      setWidth(Math.round(entries[0]?.contentRect.width ?? 0))
    );
    observer.current.observe(el);
  }, []);
  return [ref, width];
}

/**
 * Main + side column when both fit at their minimum widths (plus the gap), else stacked. Width 0
 * (not measured yet) stacks, so nothing overlaps on the first paint.
 */
export function twoColumns(width: number, mainMin: number, side: number, gap: number): string {
  return width >= mainMin + side + gap ? `minmax(0, 1fr) ${side}px` : 'minmax(0, 1fr)';
}

/** Widths (px) at which N equal cards fit without clipping their three-column stat rows. */
const FIVE_COLUMNS = 1480;
const THREE_COLUMNS = 900;
const TWO_COLUMNS = 560;

/**
 * Columns for the node page's five resource cards: 5 in a row, else 3 + 2, else 2, else 1, so
 * a card never sits alone on a row next to empty space and never gets narrower than its stats.
 */
export function cardColumns(width: number): number {
  if (width >= FIVE_COLUMNS) return 5;
  if (width >= THREE_COLUMNS) return 3;
  return width >= TWO_COLUMNS ? 2 : 1;
}
