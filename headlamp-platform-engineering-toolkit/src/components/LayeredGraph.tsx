/**
 * A deterministic layered graph: columns of boxes joined by curved links. Used for dependency
 * maps, service routing and traffic chains. Deterministic layout (no force simulation) keeps the
 * picture stable between refreshes and fast with hundreds of objects.
 */
import { Icon } from '@iconify/react';
import { alpha, Box, useTheme } from '@mui/material';
import React from 'react';
import { Severity } from '../model/findings';
import { kindStyle, SEVERITY_COLOR } from './palette';

export interface GraphBox {
  id: string;
  kind: string;
  title: string;
  subtitle?: string;
  severity?: Severity;
  /** Referenced but absent: drawn dashed in red. */
  missing?: boolean;
  /** Existence unknown (no permission to list the kind): drawn dashed in grey. */
  unverified?: boolean;
  /** "+12 more" placeholder. */
  overflow?: boolean;
}

export interface GraphLink {
  from: string;
  to: string;
  label?: string;
  dashed?: boolean;
  color?: string;
}

const HALF = 0.5;
const BOX_W = 210;
const BOX_H = 48;
const COL_GAP = 90;
const ROW_GAP = 14;
const PAD = 16;
const HEADER = 26;
const ICON = 16;
const ICON_X = 10;
const ICON_Y = 4;
const TEXT_X = 30;
const TITLE_Y = 20;
const SUB_Y = 36;
const RADIUS = 8;
const STRIPE = 4;
const DOT_INSET = 10;
const DOT_R = 4;
const LABEL_LIFT = 3;
const TITLE_CHARS = 26;
const SUB_CHARS = 30;
const LABEL_FONT = 10;
const TITLE_FONT = 12;
const SUB_FONT = 10.5;
const HEADER_FONT = 11;
const BOLD = 600;
const DASH = '5 4';
const FILL_ALPHA = 0.08;
const SELECT_STROKE = 2.5;
const STROKE = 1.2;
const LINK_ALPHA = 0.55;
const LETTER_SPACING = 0.5;
const COL_STEP = BOX_W + COL_GAP;
const ROW_STEP = BOX_H + ROW_GAP;

const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

function boxStroke(b: GraphBox, kindColor: string): string {
  if (b.missing) return SEVERITY_COLOR.error;
  if (b.severity && b.severity !== 'ok') return SEVERITY_COLOR[b.severity];
  return alpha(kindColor, LINK_ALPHA);
}

function boxNote(b: GraphBox): string {
  if (b.missing) return ' (missing)';
  return b.unverified ? ' (existence not verified)' : '';
}

export function LayeredGraph(props: {
  columns: GraphBox[][];
  links: GraphLink[];
  columnTitles?: string[];
  selected?: string;
  onSelect?: (id: string) => void;
  ariaLabel: string;
}) {
  const theme = useTheme();
  const tallest = Math.max(1, ...props.columns.map(c => c.length));
  const height = PAD + PAD + HEADER + tallest * ROW_STEP - ROW_GAP;
  const width = PAD + PAD + props.columns.length * COL_STEP - COL_GAP;

  const pos = new Map<string, { x: number; y: number }>();
  props.columns.forEach((col, ci) => {
    const offset = (tallest - col.length) * ROW_STEP * HALF;
    col.forEach((b, ri) =>
      pos.set(b.id, { x: PAD + ci * COL_STEP, y: PAD + HEADER + offset + ri * ROW_STEP })
    );
  });

  const text = theme.palette.text.primary;
  const muted = theme.palette.text.secondary;
  const paper = theme.palette.background.paper;
  const linkColor = alpha(muted, LINK_ALPHA);

  return (
    <Box sx={{ overflowX: 'auto', width: '100%' }}>
      <svg
        width={width}
        height={height}
        viewBox={`0 0 ${width} ${height}`}
        role="img"
        aria-label={props.ariaLabel}
        style={{ display: 'block', margin: '0 auto', fontFamily: theme.typography.fontFamily }}
      >
        <defs>
          <marker
            id="pet-arrow"
            viewBox="0 0 10 10"
            refX="9"
            refY="5"
            markerWidth="6"
            markerHeight="6"
            orient="auto-start-reverse"
          >
            <path d="M 0 0 L 10 5 L 0 10 z" fill={linkColor} />
          </marker>
        </defs>
        {props.columnTitles?.map((t, i) => (
          <text
            key={t + i}
            x={PAD + i * COL_STEP + BOX_W * HALF}
            y={PAD + HEADER * HALF}
            textAnchor="middle"
            fontSize={HEADER_FONT}
            fontWeight={BOLD}
            fill={muted}
            style={{ textTransform: 'uppercase', letterSpacing: LETTER_SPACING }}
          >
            {t}
          </text>
        ))}
        {props.links.map((l, i) => {
          const a = pos.get(l.from);
          const b = pos.get(l.to);
          if (!a || !b) return null;
          const forward = a.x <= b.x;
          const x1 = forward ? a.x + BOX_W : a.x;
          const x2 = forward ? b.x : b.x + BOX_W;
          const y1 = a.y + BOX_H * HALF;
          const y2 = b.y + BOX_H * HALF;
          const dx = (x2 - x1) * HALF;
          return (
            <g key={`${l.from}-${l.to}-${i}`}>
              <path
                d={`M${x1},${y1} C${x1 + dx},${y1} ${x2 - dx},${y2} ${x2},${y2}`}
                fill="none"
                stroke={l.color ?? linkColor}
                strokeWidth={STROKE}
                strokeDasharray={l.dashed ? DASH : undefined}
                markerEnd="url(#pet-arrow)"
              />
              {l.label && (
                <text
                  x={(x1 + x2) * HALF}
                  y={(y1 + y2) * HALF - LABEL_LIFT}
                  textAnchor="middle"
                  fontSize={LABEL_FONT}
                  fill={muted}
                >
                  {clip(l.label, SUB_CHARS)}
                </text>
              )}
            </g>
          );
        })}
        {props.columns.flat().map(b => {
          const p = pos.get(b.id);
          if (!p) return null;
          const ks = kindStyle(b.kind);
          const selected = props.selected === b.id;
          const clickable = !!props.onSelect && !b.overflow && !b.missing;
          return (
            <g
              key={b.id}
              transform={`translate(${p.x},${p.y})`}
              onClick={clickable ? () => props.onSelect?.(b.id) : undefined}
              style={{ cursor: clickable ? 'pointer' : 'default' }}
              role={clickable ? 'button' : undefined}
              aria-label={`${b.kind} ${b.title}`}
            >
              <title>{`${b.kind} ${b.title}${b.subtitle ? ` · ${b.subtitle}` : ''}${boxNote(
                b
              )}`}</title>
              <rect
                width={BOX_W}
                height={BOX_H}
                rx={RADIUS}
                fill={b.missing ? alpha(SEVERITY_COLOR.error, FILL_ALPHA) : paper}
                stroke={selected ? theme.palette.primary.main : boxStroke(b, ks.color)}
                strokeWidth={selected ? SELECT_STROKE : STROKE}
                strokeDasharray={b.missing || b.unverified || b.overflow ? DASH : undefined}
              />
              <rect width={STRIPE} height={BOX_H} rx={STRIPE * HALF} fill={ks.color} />
              <foreignObject x={ICON_X} y={ICON_Y} width={ICON} height={ICON}>
                <Icon icon={ks.icon} width={ICON} color={ks.color} />
              </foreignObject>
              <text x={TEXT_X} y={TITLE_Y} fontSize={TITLE_FONT} fontWeight={BOLD} fill={text}>
                {clip(b.title, TITLE_CHARS)}
              </text>
              <text x={TEXT_X} y={SUB_Y} fontSize={SUB_FONT} fill={muted}>
                {clip(b.missing ? `${b.kind} · missing` : b.subtitle ?? b.kind, SUB_CHARS)}
              </text>
              {b.severity && b.severity !== 'ok' && !b.missing && (
                <circle
                  cx={BOX_W - DOT_INSET}
                  cy={DOT_INSET}
                  r={DOT_R}
                  fill={SEVERITY_COLOR[b.severity]}
                />
              )}
            </g>
          );
        })}
      </svg>
    </Box>
  );
}
