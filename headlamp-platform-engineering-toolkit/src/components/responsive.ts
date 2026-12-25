/**
 * Layout decisions from the width a component actually has, not the viewport: the Headlamp
 * sidebar, the pod list and the side column all take space that viewport breakpoints cannot
 * see, which is how fixed minimum widths ended up overlapping the next column.
 */
import { useCallback, useRef, useState } from 'react';

/** Width of an element in px, kept current with a ResizeObserver (0 before it mounts). */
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

/** Open pod list (px). */
const LIST_WIDTH = 300;
/** Collapsed pod list. */
const RAIL_WIDTH = 48;
/** Diagnostics and Pod summary column. */
const SIDE_WIDTH = 320;
/** Narrowest main column that still fits the three-lane architecture diagram. */
const MAIN_MIN = 892;
/** Main column wide enough for two container columns in the Pod lane: keeps the list open. */
const MAIN_COMFORT = 1120;
/** Below this page width everything stacks in one column. */
const STACK_BELOW = 760;
/** SECTION_GAP (2 spacing units) in px. */
const GAP = 16;
const MAX_WIDTH = 2560;

/** Pod Inspector page geometry (px). */
export const INSPECTOR = {
  listWidth: LIST_WIDTH,
  railWidth: RAIL_WIDTH,
  sideWidth: SIDE_WIDTH,
  mainMin: MAIN_MIN,
  mainComfort: MAIN_COMFORT,
  stackBelow: STACK_BELOW,
  gap: GAP,
  maxWidth: MAX_WIDTH,
} as const;

/** The architecture diagram's own breakpoint: three lanes with connectors, or stacked. */
export const LANES_MIN = 860;

const ONE_COLUMN = 1;
const TWO_COLUMNS = 2;

export type ListPref = 'auto' | 'open' | 'closed';
export type ListMode = 'side' | 'rail' | 'top' | 'top-collapsed';

export interface InspectorLayout {
  list: ListMode;
  /** Diagnostics / summary next to the main column, or below it. */
  side: 'right' | 'below';
  /** Columns of the side panels when they are below (1 or 2). */
  sideColumns: number;
  /** Width left for the main column. */
  main: number;
}

/**
 * Space goes to the architecture first: in 'auto' the pod list stays open only when the main
 * column can still hold the three-lane diagram with two container columns next to the side
 * column; otherwise it collapses to a rail. The side column moves below the main column only when even that does not fit.
 */
export function inspectorLayout(pageWidth: number, pref: ListPref): InspectorLayout {
  const { listWidth, railWidth, sideWidth, mainMin, mainComfort, stackBelow, gap } = INSPECTOR;
  if (pageWidth < stackBelow)
    return {
      list: pref === 'open' ? 'top' : 'top-collapsed',
      side: 'below',
      sideColumns: ONE_COLUMN,
      main: pageWidth,
    };
  const roomy = pageWidth >= listWidth + gap + mainComfort + gap + sideWidth;
  const open = pref === 'open' || (pref === 'auto' && roomy);
  const detail = pageWidth - (open ? listWidth : railWidth) - gap;
  const right = detail >= mainMin + gap + sideWidth;
  return {
    list: open ? 'side' : 'rail',
    side: right ? 'right' : 'below',
    sideColumns: !right && detail >= sideWidth * TWO_COLUMNS + gap ? TWO_COLUMNS : ONE_COLUMN,
    main: right ? detail - gap - sideWidth : detail,
  };
}
