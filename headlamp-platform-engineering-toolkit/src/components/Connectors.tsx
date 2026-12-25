/**
 * Draws connectors between DOM anchors. Children register anchors with useAnchor(id); the layer
 * measures them relative to its own box and draws SVG curves underneath the cards (cards sit on
 * z-index 2, the curves on 1, lane backgrounds below both). It re-measures when its box or any
 * anchor resizes (a card expanding, a group collapsing, the window, late fonts).
 */
import { Box } from '@mui/material';
import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from 'react';
import { Connector, ConnectorKind, ConnectorTone } from '../model/podDiagram';
import { FLOW_COLOR, SEVERITY_COLOR } from './palette';

export const TONE_COLOR: Record<ConnectorTone, string> = {
  ok: FLOW_COLOR.incoming,
  warning: SEVERITY_COLOR.warning,
  error: SEVERITY_COLOR.error,
  inferred: FLOW_COLOR.outgoing,
  policy: FLOW_COLOR.policy,
  rw: FLOW_COLOR.mount,
  ro: FLOW_COLOR.mount,
};

/** Stacking inside the diagram: lane backgrounds < curves < cards. */
export const Z_CURVES = 1;
export const Z_NODES = 2;

interface Registry {
  add(id: string, el: HTMLElement): void;
  remove(id: string, el: HTMLElement): void;
}

const AnchorContext = createContext<Registry | null>(null);

/** Callback ref that registers the element as anchor `id` while it is mounted. */
export function useAnchor(id: string | undefined): (el: HTMLElement | null) => void {
  const reg = useContext(AnchorContext);
  const last = useRef<HTMLElement | null>(null);
  return useCallback(
    (el: HTMLElement | null) => {
      if (!reg || !id) return;
      if (el) {
        last.current = el;
        reg.add(id, el);
        return;
      }
      if (last.current) reg.remove(id, last.current);
      last.current = null;
    },
    [reg, id]
  );
}

type Side = 'left' | 'right' | 'top' | 'bottom';
interface Point {
  x: number;
  y: number;
}
interface Rect {
  left: number;
  top: number;
  right: number;
  bottom: number;
  width: number;
  height: number;
}

const SIDES: Record<ConnectorKind, [Side, Side]> = {
  in: ['right', 'left'],
  out: ['right', 'left'],
  mount: ['bottom', 'top'],
};

/** Above this size an anchor is a box (a card, the Pod): attach level with the other end. */
const TALL = 56;
const WIDE = 120;
const EDGE = 14;
const MIN_BEND = 28;
const HALF = 2;

const clamp = (v: number, lo: number, hi: number) => Math.min(Math.max(v, lo), Math.max(lo, hi));
const midY = (r: Rect, other: Point) =>
  r.height > TALL ? clamp(other.y, r.top + EDGE, r.bottom - EDGE) : r.top + r.height / HALF;
const midX = (r: Rect, other: Point) =>
  r.width > WIDE ? clamp(other.x, r.left + EDGE, r.right - EDGE) : r.left + r.width / HALF;

const ATTACH: Record<Side, (r: Rect, other: Point) => Point> = {
  left: (r, o) => ({ x: r.left, y: midY(r, o) }),
  right: (r, o) => ({ x: r.right, y: midY(r, o) }),
  top: (r, o) => ({ x: midX(r, o), y: r.top }),
  bottom: (r, o) => ({ x: midX(r, o), y: r.bottom }),
};

const centre = (r: Rect): Point => ({ x: r.left + r.width / HALF, y: r.top + r.height / HALF });

function curve(a: Point, b: Point, vertical: boolean): string {
  if (vertical) {
    const dy = Math.max(MIN_BEND, Math.abs(b.y - a.y) / HALF);
    return `M${a.x},${a.y} C${a.x},${a.y + dy} ${b.x},${b.y - dy} ${b.x},${b.y}`;
  }
  const dx = Math.max(MIN_BEND, Math.abs(b.x - a.x) / HALF);
  return `M${a.x},${a.y} C${a.x + dx},${a.y} ${b.x - dx},${b.y} ${b.x},${b.y}`;
}

interface Drawn {
  c: Connector;
  d: string;
  a: Point;
  b: Point;
}

const visible = (el: HTMLElement | undefined): el is HTMLElement =>
  !!el && el.isConnected && el.getClientRects().length > 0;

export const STROKE = 1.6;
const STROKE_FOCUS = 2.6;
const HIT_STROKE = 10;
const DIM_OPACITY = 0.1;
const BASE_OPACITY = 0.85;
const MOUNT_OPACITY = 0.55;
const DOT_R = 2.5;
const ARROW = 7;
const DASH: Record<ConnectorTone, string | undefined> = {
  ok: undefined,
  warning: '6 4',
  error: '5 4',
  inferred: '6 4',
  policy: '2 4',
  rw: undefined,
  ro: '4 3',
};
const TONES = Object.keys(TONE_COLOR) as ConnectorTone[];

function opacityOf(c: Connector, related: Set<string> | null): number {
  if (related) return related.has(c.id) ? 1 : DIM_OPACITY;
  return c.kind === 'mount' ? MOUNT_OPACITY : BASE_OPACITY;
}

export function ConnectorLayer(props: {
  connectors: Connector[];
  /** Connector ids to highlight; null when nothing is focused. */
  related: Set<string> | null;
  onHover?: (key: string | null) => void;
  children: React.ReactNode;
}) {
  // Colons of React ids, which are not valid in url(#…) references: matches ":" in ":r1:";
  // leaves "r1" alone.
  // https://regex101.com/?regex=%3A&testString=%3Ar1%3A
  const uid = useId().replace(/:/g, '');
  const wrap = useRef<HTMLDivElement | null>(null);
  const anchors = useRef(new Map<string, HTMLElement>());
  const connectors = useRef(props.connectors);
  connectors.current = props.connectors;
  const frame = useRef(0);
  const [drawn, setDrawn] = useState<Drawn[]>([]);

  const measure = useCallback(() => {
    cancelAnimationFrame(frame.current);
    frame.current = requestAnimationFrame(() => {
      const el0 = wrap.current;
      const box = el0?.getBoundingClientRect();
      if (!el0 || !box) return;
      // Client rects include ancestor transforms (zoomed containers); the SVG draws in the
      // wrapper's own CSS pixels, so divide the scale back out.
      const scale = el0.offsetWidth ? box.width / el0.offsetWidth : 1;
      const rectOf = (ids: string[]): Rect | undefined => {
        const el = ids.map(i => anchors.current.get(i)).find(visible);
        if (!el) return undefined;
        const r = el.getBoundingClientRect();
        return {
          left: (r.left - box.left) / scale,
          top: (r.top - box.top) / scale,
          right: (r.right - box.left) / scale,
          bottom: (r.bottom - box.top) / scale,
          width: r.width / scale,
          height: r.height / scale,
        };
      };
      setDrawn(
        connectors.current.flatMap(c => {
          const ra = rectOf(c.from);
          const rb = rectOf(c.to);
          if (!ra || !rb) return [];
          const [sa, sb] = SIDES[c.kind];
          const a = ATTACH[sa](ra, centre(rb));
          const b = ATTACH[sb](rb, a);
          return [{ c, a, b, d: curve(a, b, c.kind === 'mount') }];
        })
      );
    });
  }, []);

  const observer = useMemo(
    () => (typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(() => measure())),
    [measure]
  );
  const registry = useMemo<Registry>(
    () => ({
      add: (id, el) => {
        anchors.current.set(id, el);
        observer?.observe(el);
        measure();
      },
      remove: (id, el) => {
        observer?.unobserve(el);
        if (anchors.current.get(id) === el) anchors.current.delete(id);
        measure();
      },
    }),
    [observer, measure]
  );
  const setWrap = useCallback(
    (el: HTMLDivElement | null) => {
      if (wrap.current) observer?.unobserve(wrap.current);
      wrap.current = el;
      if (el) observer?.observe(el);
      measure();
    },
    [observer, measure]
  );
  useEffect(measure, [props.connectors, measure]);
  useEffect(
    () => () => {
      cancelAnimationFrame(frame.current);
      observer?.disconnect();
    },
    [observer]
  );

  const marker = (tone: ConnectorTone) => `pet-arrow-${uid}-${tone}`;
  return (
    <AnchorContext.Provider value={registry}>
      <Box ref={setWrap} position="relative" sx={{ isolation: 'isolate' }}>
        <svg
          aria-hidden
          style={{
            position: 'absolute',
            inset: 0,
            width: '100%',
            height: '100%',
            overflow: 'visible',
            zIndex: Z_CURVES,
            pointerEvents: 'none',
          }}
        >
          <defs>
            {TONES.map(t => (
              <marker
                key={t}
                id={marker(t)}
                viewBox={`0 0 ${ARROW} ${ARROW}`}
                refX={ARROW}
                refY={ARROW / HALF}
                markerWidth={ARROW}
                markerHeight={ARROW}
                markerUnits="userSpaceOnUse"
                orient="auto"
              >
                <path d={`M0,0 L${ARROW},${ARROW / HALF} L0,${ARROW} z`} fill={TONE_COLOR[t]} />
              </marker>
            ))}
          </defs>
          {drawn.map(({ c, d, a, b }) => {
            const focused = !!props.related?.has(c.id);
            const color = TONE_COLOR[c.tone];
            return (
              <g key={c.id} opacity={opacityOf(c, props.related)}>
                <path
                  d={d}
                  fill="none"
                  stroke="transparent"
                  strokeWidth={HIT_STROKE}
                  style={{ pointerEvents: 'stroke' }}
                  onMouseEnter={() => props.onHover?.(c.keys[0])}
                  onMouseLeave={() => props.onHover?.(null)}
                >
                  <title>{c.title}</title>
                </path>
                <path
                  d={d}
                  fill="none"
                  stroke={color}
                  strokeWidth={focused ? STROKE_FOCUS : STROKE}
                  strokeDasharray={c.dashed ? DASH[c.tone] ?? DASH.warning : undefined}
                  strokeLinecap="round"
                  markerEnd={c.kind === 'mount' ? undefined : `url(#${marker(c.tone)})`}
                />
                {c.kind === 'mount' && (
                  <>
                    <circle cx={a.x} cy={a.y} r={DOT_R} fill={color} />
                    <circle cx={b.x} cy={b.y} r={DOT_R} fill={color} />
                  </>
                )}
              </g>
            );
          })}
        </svg>
        {props.children}
      </Box>
    </AnchorContext.Provider>
  );
}
