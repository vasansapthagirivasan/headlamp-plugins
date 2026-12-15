/**
 * "Traffic" view of an application: Ingress → Service → workload → pods, left to right. Each
 * workload is one card (health, image, why it is unhealthy, CPU / memory, what it uses) with
 * its pods beside it, drawn as a list, a grid or a summary depending on how many there are.
 * Lines carrying traffic move (CSS only; off when the system asks for less motion).
 */
import { Icon } from '@iconify/react';
import { Box, Typography, useTheme } from '@mui/material';
import React from 'react';
import { imageShort } from '../model/display';
import { RelatedObject } from '../model/lanes';
import {
  Box as Rect,
  GRID_COLS,
  podMode,
  TrafficLayout,
  TrafficModel,
  TrafficWorkload,
} from '../model/traffic';
import { TreeNode } from '../model/tree';
import { age, formatCpu, formatMem, podResources } from '../model/units';
import { CATEGORY_LABEL, shortName } from '../model/view';
import { errorText, HEALTH, kindIcon, warningText } from './common';
import { Usage } from './Pods';

export const COLOR = {
  networking: '#2bb39a',
  workloads: '#8b83e6',
  config: '#e07a52',
  secret: '#e3a23b',
  access: '#9a9a9a',
  policy: '#d9668f',
  storage: '#4f9be8',
  other: '#9a9a9a',
  old: '#7f8ea8',
};

/** Above this many lines, the moving dashes are turned off. */
const MAX_ANIMATED = 150;

const healthColor = (n: TreeNode) => HEALTH[n.health || 'Unknown']?.color || HEALTH.Unknown.color;

interface Props {
  model: TrafficModel;
  layout: TrafficLayout;
  appName: string;
  selectedId: string | null;
  /** Objects related to the selected one (outlined). */
  related: Set<string>;
  usage: Usage | null;
  query: string;
  animate: boolean;
  onSelect: (id: string) => void;
  onOpenPods?: () => void;
}

function useCard() {
  const theme = useTheme();
  const dark = theme.palette.mode === 'dark';
  return {
    theme,
    bg: theme.palette.background.paper,
    border: theme.palette.divider,
    muted: theme.palette.text.secondary,
    tint: (c: string) => `${c}${dark ? '33' : '22'}`,
  };
}

function Card({
  box,
  id,
  selected,
  related,
  dimmed,
  edge,
  onSelect,
  label,
  children,
}: {
  box: Rect;
  id: string;
  selected: boolean;
  related: boolean;
  dimmed: boolean;
  /** Colour of the thick left edge (workloads), else a thin full border. */
  edge?: string;
  onSelect: (id: string) => void;
  label: string;
  children: React.ReactNode;
}) {
  const c = useCard();
  const ring = selected ? c.theme.palette.primary.main : related ? c.theme.palette.info.main : '';
  return (
    <Box
      role="button"
      tabIndex={0}
      aria-label={label}
      data-nid={id}
      onClick={() => onSelect(id)}
      onKeyDown={e => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          onSelect(id);
        }
      }}
      sx={{
        position: 'absolute',
        left: box.x,
        top: box.y,
        width: box.w,
        height: box.h,
        bgcolor: c.bg,
        border: `1px solid ${ring || c.border}`,
        borderLeft: edge ? `4px solid ${edge}` : undefined,
        borderRadius: edge ? '0 8px 8px 0' : '8px',
        boxShadow: ring ? `0 0 0 2px ${ring}` : 1,
        px: 1.25,
        py: 0.75,
        cursor: 'pointer',
        overflow: 'hidden',
        opacity: dimmed ? 0.35 : 1,
        transition: 'box-shadow .15s, opacity .15s',
        '&:hover': { boxShadow: 4 },
      }}
    >
      {children}
    </Box>
  );
}

function Title({
  icon,
  color,
  name,
  sub,
}: {
  icon: string;
  color: string;
  name: string;
  sub?: string;
}) {
  return (
    <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.75, minWidth: 0 }}>
      <Box
        sx={{
          width: 22,
          height: 22,
          borderRadius: '6px',
          bgcolor: color,
          color: '#fff',
          display: 'inline-flex',
          alignItems: 'center',
          justifyContent: 'center',
          flex: 'none',
        }}
      >
        <Icon icon={icon} width={15} />
      </Box>
      <Typography variant="body2" sx={{ fontWeight: 600 }} noWrap title={name}>
        {name}
      </Typography>
      {sub && (
        <Typography variant="caption" color="text.secondary" noWrap sx={{ flex: 'none' }}>
          {sub}
        </Typography>
      )}
    </Box>
  );
}

const line = { fontSize: '0.75rem', lineHeight: '17px' };

/** Coloured chips for what a workload uses: ConfigMaps, Secrets, ServiceAccount, PVCs. */
function UseChips({ uses, onSelect }: { uses: RelatedObject[]; onSelect: (id: string) => void }) {
  const c = useCard();
  const byKind = new Map<string, RelatedObject[]>();
  for (const u of uses) byKind.set(u.kind, [...(byKind.get(u.kind) || []), u]);
  const spec: Array<[string, string, string, string]> = [
    ['ConfigMap', 'cm', COLOR.config, 'mdi:file-cog-outline'],
    ['Secret', 'secret', COLOR.secret, 'mdi:lock-outline'],
    ['PersistentVolumeClaim', 'pvc', COLOR.storage, 'mdi:database-outline'],
    ['ServiceAccount', 'sa', COLOR.access, 'mdi:account-outline'],
  ];
  return (
    <Box sx={{ display: 'flex', gap: 0.5, mt: 0.5, flexWrap: 'nowrap', overflow: 'hidden' }}>
      {spec.map(([kind, short, color, icon]) => {
        const list = byKind.get(kind) || [];
        if (!list.length) return null;
        const one = list.length === 1;
        const target = list.find(u => u.node);
        return (
          <Box
            key={kind}
            component="span"
            title={list.map(u => u.name).join('\n')}
            onClick={e => {
              if (!target) return;
              e.stopPropagation();
              onSelect(target.id);
            }}
            sx={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: 0.4,
              px: 0.75,
              borderRadius: '5px',
              fontSize: '0.7rem',
              fontWeight: 600,
              lineHeight: '19px',
              whiteSpace: 'nowrap',
              bgcolor: c.tint(color),
              color,
              maxWidth: 170,
              overflow: 'hidden',
              textOverflow: 'ellipsis',
            }}
          >
            <Icon icon={icon} width={12} />
            {one ? `${short} ${list[0].name}` : `${list.length} ${short}`}
          </Box>
        );
      })}
    </Box>
  );
}

function WorkloadCard({
  w,
  appName,
  usage,
}: {
  w: TrafficWorkload;
  appName: string;
  usage: Usage | null;
}) {
  const n = w.node;
  const running = w.pods.filter(p => p.pod?.status?.phase === 'Running').map(p => p.pod!);
  const req = podResources(running);
  let cpu = 0;
  let mem = 0;
  for (const p of running) {
    const u = usage?.[`${p.metadata.namespace}/${p.metadata.name}`];
    cpu += u?.cpu || 0;
    mem += u?.mem || 0;
  }
  const p = w.problems[0];
  const bad = n.health === 'Degraded' || n.health === 'Missing';
  return (
    <>
      <Title
        icon={kindIcon(n.kind)}
        color={COLOR.workloads}
        name={shortName(n.name, [appName], 44)}
        sub={`${n.kind}${w.revision ? ` · rev ${w.revision}` : ''}${
          w.exposed || n.kind === 'Application' ? '' : ' · not exposed'
        }`}
      />
      {w.images.length > 0 && (
        <Typography
          sx={{ ...line, fontFamily: 'monospace', color: 'text.secondary' }}
          noWrap
          title={w.images.join('\n')}
        >
          {w.images.slice(0, 2).map(imageShort).join(' · ')}
          {w.images.length > 2 ? ` +${w.images.length - 2}` : ''}
        </Typography>
      )}
      {p && (
        <Typography
          sx={{ ...line, color: bad ? errorText : warningText }}
          noWrap
          title={w.problems.map(x => `${x.node.name}: ${x.reason}`).join('\n')}
        >
          {bad ? '✖' : '⚠'} {p.reason}
          {p.since ? ` · ${age(p.since)}` : ''}
          {w.problems.length > 1 ? ` · +${w.problems.length - 1} more` : ''}
        </Typography>
      )}
      {usage && w.pods.length > 0 && (
        <Typography sx={{ ...line, color: 'text.secondary' }} noWrap>
          CPU {formatCpu(cpu)}
          {req.cpu ? ` of ${formatCpu(req.cpu)}` : ''} · Mem {formatMem(mem)}
          {req.mem ? ` of ${formatMem(req.mem)}` : ''}
        </Typography>
      )}
    </>
  );
}

function podColor(p: TreeNode, w: TrafficWorkload): string {
  if (p.health && p.health !== 'Healthy') return healthColor(p);
  if (w.newPods.size && !w.newPods.has(p.id)) return COLOR.old;
  return HEALTH.Healthy.color;
}

function PodsBox({
  w,
  box,
  selectedId,
  onSelect,
  onOpenPods,
}: {
  w: TrafficWorkload;
  box: Rect;
  selectedId: string | null;
  onSelect: (id: string) => void;
  onOpenPods?: () => void;
}) {
  const c = useCard();
  const pods = w.pods;
  const mode = podMode(pods.length);
  const problems = pods.filter(p => p.health && p.health !== 'Healthy');
  const ready = pods.filter(p => p.health === 'Healthy').length;
  const rollout = w.newPods.size > 0;
  const segments: Array<[number, string]> = rollout
    ? [
        [
          pods.filter(p => w.newPods.has(p.id) && p.health === 'Healthy').length,
          HEALTH.Healthy.color,
        ],
        [pods.filter(p => !w.newPods.has(p.id) && p.health === 'Healthy').length, COLOR.old],
        [problems.length, HEALTH.Progressing.color],
      ]
    : [
        [ready, HEALTH.Healthy.color],
        [problems.filter(p => p.health === 'Progressing').length, HEALTH.Progressing.color],
        [problems.filter(p => p.health !== 'Progressing').length, HEALTH.Degraded.color],
      ];
  const short = (p: TreeNode) => shortName(p.name, [w.node.name], 30);
  return (
    <Box
      sx={{
        position: 'absolute',
        left: box.x,
        top: box.y,
        width: box.w,
        height: box.h,
        bgcolor: c.bg,
        border: `1px solid ${c.border}`,
        borderRadius: '8px',
        px: 1.25,
        py: 0.75,
        overflow: 'hidden',
      }}
    >
      {mode === 'list' ? (
        pods.map(p => (
          <Box
            key={p.id}
            role="button"
            tabIndex={0}
            data-nid={p.id}
            aria-label={`Pod ${p.name}`}
            onClick={() => onSelect(p.id)}
            onKeyDown={e => (e.key === 'Enter' || e.key === ' ') && onSelect(p.id)}
            sx={{ display: 'flex', alignItems: 'center', gap: 0.75, height: 24, cursor: 'pointer' }}
          >
            <Box
              sx={{
                width: 14,
                height: 14,
                borderRadius: '3px',
                bgcolor: podColor(p, w),
                flex: 'none',
                outline: p.id === selectedId ? `2px solid ${c.theme.palette.primary.main}` : 'none',
                outlineOffset: 1,
              }}
            />
            <Typography sx={line} noWrap>
              {short(p)}
            </Typography>
            <Typography
              sx={{
                ...line,
                color: p.health === 'Healthy' ? 'text.secondary' : healthColor(p),
              }}
              noWrap
            >
              {(p.healthMessage || '').split(' · ')[0]}
              {p.info.find(i => /restart/.test(i))
                ? ` · ${p.info.find(i => /restart/.test(i))}`
                : ''}
            </Typography>
          </Box>
        ))
      ) : (
        <>
          <Box sx={{ display: 'flex', height: 8, borderRadius: 4, overflow: 'hidden', mt: 0.5 }}>
            {segments.map(([count, color], i) =>
              count ? <Box key={i} sx={{ flex: count, bgcolor: color }} /> : null
            )}
          </Box>
          <Typography sx={{ ...line, mt: 0.5 }} noWrap>
            {rollout ? (
              <>
                <span style={{ color: HEALTH.Healthy.color }}>{segments[0][0]} new</span> ·{' '}
                <span style={{ color: COLOR.old }}>{segments[1][0]} old</span>
                {problems.length ? ` · ${problems.length} starting` : ''}
              </>
            ) : (
              <>
                <span style={{ color: HEALTH.Healthy.color }}>
                  {ready}/{pods.length} ready
                </span>
                {problems.length ? (
                  <span style={{ color: HEALTH.Degraded.color }}>
                    {' '}
                    · {problems.length} not ready
                  </span>
                ) : null}
              </>
            )}
          </Typography>
          {mode === 'grid' && (
            <Box
              sx={{
                display: 'grid',
                gridTemplateColumns: `repeat(${GRID_COLS}, 10px)`,
                gap: '3px',
                mt: 0.75,
              }}
            >
              {pods.map(p => (
                <Box
                  key={p.id}
                  data-nid={p.id}
                  title={`${p.name}\n${p.healthMessage || ''}`}
                  onClick={() => onSelect(p.id)}
                  sx={{
                    width: 10,
                    height: 10,
                    borderRadius: '2px',
                    bgcolor: podColor(p, w),
                    cursor: 'pointer',
                    outline:
                      p.id === selectedId ? `2px solid ${c.theme.palette.primary.main}` : 'none',
                  }}
                />
              ))}
            </Box>
          )}
          {problems.slice(0, 3).map(p => (
            <Typography
              key={p.id}
              onClick={() => onSelect(p.id)}
              sx={{ ...line, color: healthColor(p), cursor: 'pointer', mt: 0.25 }}
              noWrap
            >
              ● {short(p)} · {(p.healthMessage || '').split(' · ')[0]}
            </Typography>
          ))}
          {onOpenPods && (
            <Typography
              onClick={onOpenPods}
              sx={{ ...line, color: 'primary.main', cursor: 'pointer', mt: 0.25 }}
            >
              Open all {pods.length} in the Pods tab →
            </Typography>
          )}
        </>
      )}
    </Box>
  );
}

function SidePanel({
  model,
  box,
  onSelect,
}: {
  model: TrafficModel;
  box: Rect;
  onSelect: (id: string) => void;
}) {
  const c = useCard();
  const [open, setOpen] = React.useState<string | null>(null);
  if (!model.side.length && !model.checks.length) return null;
  return (
    <Box
      sx={{
        position: 'absolute',
        left: box.x,
        top: box.y,
        width: box.w,
        border: `1px dashed ${c.border}`,
        borderRadius: '8px',
        px: 1.25,
        py: 0.75,
        bgcolor: c.bg,
      }}
    >
      {model.side.map(g => {
        const unused = g.nodes.filter(n => !model.usedIds.has(n.id)).length;
        const color = COLOR[g.category as keyof typeof COLOR] || COLOR.other;
        return (
          <Box key={g.category}>
            <Box
              role="button"
              tabIndex={0}
              aria-expanded={open === g.category}
              onClick={() => setOpen(open === g.category ? null : g.category)}
              sx={{
                display: 'flex',
                alignItems: 'center',
                gap: 0.75,
                height: 30,
                cursor: 'pointer',
                borderBottom: `1px solid ${c.border}`,
              }}
            >
              <Box sx={{ width: 10, height: 10, borderRadius: '2px', bgcolor: color }} />
              <Typography variant="body2" sx={{ flex: 1 }}>
                {CATEGORY_LABEL[g.category]}
              </Typography>
              <Typography variant="caption" color="text.secondary">
                {g.nodes.length}
                {g.category === 'config' ? (unused ? ` · ${unused} unused` : ' · all used') : ''}
              </Typography>
              <Icon icon={open === g.category ? 'mdi:chevron-up' : 'mdi:chevron-down'} />
            </Box>
            {open === g.category &&
              g.nodes.map(n => (
                <Typography
                  key={n.id}
                  data-nid={n.id}
                  onClick={() => onSelect(n.id)}
                  sx={{
                    ...line,
                    pl: 2.25,
                    cursor: 'pointer',
                    '&:hover': { color: 'primary.main' },
                  }}
                  noWrap
                  title={`${n.kind} ${n.name}`}
                >
                  {n.kind} {n.name}
                  {g.category === 'config' && !model.usedIds.has(n.id) ? ' (unused)' : ''}
                </Typography>
              ))}
          </Box>
        );
      })}
      {model.checks.length > 0 && (
        <Box sx={{ mt: 0.75 }}>
          <Typography variant="body2" sx={{ color: warningText, fontWeight: 600 }}>
            ⚠ Checks · {model.checks.length}
          </Typography>
          {model.checks.slice(0, 4).map((p, i) => (
            <Typography
              key={i}
              onClick={() => onSelect(p.node.id)}
              sx={{ ...line, cursor: 'pointer', color: 'text.secondary' }}
              title={`${p.node.kind} ${p.node.name}: ${p.reason}`}
            >
              {p.node.kind} {p.node.name}: {p.reason}
            </Typography>
          ))}
        </Box>
      )}
    </Box>
  );
}

export function TrafficView({
  model,
  layout,
  appName,
  selectedId,
  related,
  usage,
  query,
  animate,
  onSelect,
  onOpenPods,
}: Props) {
  const c = useCard();
  const q = query.trim().toLowerCase();
  const dim = (n: TreeNode) =>
    !!q && !n.name.toLowerCase().includes(q) && !n.kind.toLowerCase().includes(q);
  const focus = (ids: string[]) =>
    !selectedId || ids.includes(selectedId) || ids.some(id => related.has(id));

  type Edge = {
    key: string;
    d: string;
    color: string;
    flow: boolean;
    broken?: boolean;
    on: boolean;
    label?: { x: number; y: number; text: string };
  };
  const edges: Edge[] = [];
  const path = (a: Rect, ay: number, b: Rect, by: number) => {
    const x1 = a.x + a.w;
    const x2 = b.x;
    const mx = (x1 + x2) / 2;
    return `M${x1},${ay} C${mx},${ay} ${mx},${by} ${x2},${by}`;
  };
  for (const i of model.ingresses) {
    const a = layout.ingress.get(i.node.id);
    for (const sid of i.services) {
      const b = layout.service.get(sid);
      const s = model.services.find(x => x.node.id === sid);
      if (!a || !b) continue;
      edges.push({
        key: `${i.node.id}>${sid}`,
        d: path(a, a.y + a.h / 2, b, b.y + b.h / 2),
        color: COLOR.networking,
        flow: !!s && s.ready > 0,
        on: focus([i.node.id, sid]),
      });
    }
  }
  for (const s of model.services) {
    const a = layout.service.get(s.node.id);
    if (!a) continue;
    s.targets.forEach((t, k) => {
      const b = layout.workload.get(t);
      if (!b) return;
      const broken = s.total > 0 && s.ready === 0;
      edges.push({
        key: `${s.node.id}>${t}`,
        d: path(a, a.y + a.h / 2, b, b.y + Math.min(b.h / 2, 30)),
        color: broken ? HEALTH.Degraded.color : COLOR.workloads,
        flow: s.ready > 0,
        broken,
        on: focus([s.node.id, t]),
        label:
          k === 0 && s.ports
            ? {
                x: a.x + a.w + 6,
                y: a.y + a.h / 2 - 6,
                // The first port only, without the node port (the Service card shows it).
                text: s.ports.split(', ')[0].replace(/ \(node \d+\)/, ''),
              }
            : undefined,
      });
    });
  }
  for (const w of model.workloads) {
    const a = layout.workload.get(w.node.id);
    const b = layout.pods.get(w.node.id);
    if (!a || !b) continue;
    edges.push({
      key: `${w.node.id}>pods`,
      d: `M${a.x + a.w},${a.y + 22} L${b.x},${b.y + 22}`,
      color: c.muted,
      flow: false,
      on: focus([w.node.id, ...w.pods.map(p => p.id)]),
    });
  }
  const moving = animate && edges.length <= MAX_ANIMATED;

  return (
    <Box sx={{ position: 'relative', width: layout.width, height: layout.height }}>
      {layout.columns.map(col => (
        <Typography
          key={col.label}
          variant="overline"
          sx={{
            position: 'absolute',
            left: col.x + 2,
            top: 0,
            lineHeight: '24px',
            color: 'text.secondary',
          }}
        >
          {col.label}
        </Typography>
      ))}
      <svg
        width={layout.width}
        height={layout.height}
        style={{ position: 'absolute', inset: 0, overflow: 'visible' }}
        aria-hidden
      >
        <style>
          {`.argo-flow{stroke-dasharray:7 5;animation:argo-flow 1.1s linear infinite}
@keyframes argo-flow{to{stroke-dashoffset:-12}}
@media (prefers-reduced-motion: reduce){.argo-flow{animation:none}}`}
        </style>
        {edges.map(e => (
          <g key={e.key} opacity={e.on ? 1 : 0.25}>
            <path
              d={e.d}
              fill="none"
              stroke={e.color}
              strokeWidth={e.on && selectedId ? 2.5 : 1.75}
              strokeDasharray={e.broken ? '5 4' : undefined}
              className={moving && e.flow ? 'argo-flow' : undefined}
            />
            {e.label && (
              <text x={e.label.x} y={e.label.y} fontSize={11} fill={c.muted}>
                {e.label.text.length > 16 ? `${e.label.text.slice(0, 15)}…` : e.label.text}
              </text>
            )}
          </g>
        ))}
      </svg>
      {model.ingresses.map(i => {
        const box = layout.ingress.get(i.node.id)!;
        return (
          <Card
            key={i.node.id}
            box={box}
            id={i.node.id}
            label={`Ingress ${i.node.name}`}
            selected={selectedId === i.node.id}
            related={related.has(i.node.id)}
            dimmed={dim(i.node)}
            onSelect={onSelect}
          >
            <Title
              icon="mdi:web"
              color={COLOR.networking}
              name={shortName(i.node.name, [appName], 26)}
            />
            {new Set(i.routes.map(r => r.host)).size === 1 && i.routes[0].host !== '*' && (
              <Typography sx={{ ...line, color: 'text.secondary' }} noWrap title={i.routes[0].host}>
                {i.routes[0].host}
              </Typography>
            )}
            {i.routes.slice(0, 4).map((r, k) => (
              <Typography
                key={k}
                sx={{ ...line, color: 'text.secondary' }}
                noWrap
                title={`${r.host}${r.path} → ${r.service}`}
              >
                {new Set(i.routes.map(x => x.host)).size > 1 && r.host !== '*' ? `${r.host} ` : ''}
                <b>{r.path}</b> → {shortName(r.service, [appName], 22)}
              </Typography>
            ))}
            {i.routes.length > 4 && (
              <Typography sx={{ ...line, color: 'text.secondary' }}>
                +{i.routes.length - 4} more
              </Typography>
            )}
          </Card>
        );
      })}
      {model.services.map(s => {
        const box = layout.service.get(s.node.id)!;
        const ok = s.total > 0 && s.ready === s.total;
        return (
          <Card
            key={s.node.id}
            box={box}
            id={s.node.id}
            label={`Service ${s.node.name}`}
            selected={selectedId === s.node.id}
            related={related.has(s.node.id)}
            dimmed={dim(s.node)}
            onSelect={onSelect}
          >
            <Title
              icon="mdi:lan"
              color={COLOR.networking}
              name={shortName(s.node.name, [appName], 26)}
            />
            <Typography
              sx={{ ...line, color: 'text.secondary' }}
              noWrap
              title={`${s.type} · ${s.ports}`}
            >
              {s.type}
              {s.ports ? ` · ${s.ports}` : ''}
            </Typography>
            <Typography
              sx={{
                ...line,
                color: s.external
                  ? 'text.secondary'
                  : ok
                  ? 'success.main'
                  : s.ready === 0
                  ? errorText
                  : warningText,
              }}
              noWrap
            >
              {s.external ? 'no selector' : `${s.ready}/${s.total} endpoints ready`}
            </Typography>
          </Card>
        );
      })}
      {model.workloads.map(w => {
        const box = layout.workload.get(w.node.id)!;
        const pods = layout.pods.get(w.node.id);
        return (
          <React.Fragment key={w.node.id}>
            <Card
              box={box}
              id={w.node.id}
              label={`${w.node.kind} ${w.node.name}`}
              selected={selectedId === w.node.id}
              related={related.has(w.node.id)}
              dimmed={dim(w.node)}
              edge={healthColor(w.node)}
              onSelect={onSelect}
            >
              <WorkloadCard w={w} appName={appName} usage={usage} />
              {w.uses.length > 0 && <UseChips uses={w.uses} onSelect={onSelect} />}
            </Card>
            {pods && (
              <PodsBox
                w={w}
                box={pods}
                selectedId={selectedId}
                onSelect={onSelect}
                onOpenPods={podMode(w.pods.length) === 'list' ? undefined : onOpenPods}
              />
            )}
          </React.Fragment>
        );
      })}
      <SidePanel model={model} box={layout.side} onSelect={onSelect} />
    </Box>
  );
}
