/**
 * Compact pieces of the application list, shared by the cards and the table: why an app needs
 * attention, how many of its pods are ready, where it deploys, where it comes from, when it last
 * changed, and the details (sources, images, commits, usage, labels) kept one click away.
 */
import { Icon } from '@iconify/react';
import { DateLabel } from '@kinvolk/headlamp-plugin/lib/CommonComponents';
import { Box, Chip, IconButton, Link as MuiLink, Tooltip, Typography } from '@mui/material';
import React from 'react';
import {
  commitURL,
  healthOf,
  IN_CLUSTER,
  isAutoSync,
  shortRepo,
  shortRevision,
  sourceLabel,
  sourcesOf,
} from '../model/app';
import {
  appIssues,
  causedBy,
  imageShort,
  lastChange,
  podSummary,
  repoName,
  sourceShort,
} from '../model/display';
import { ApplicationJson } from '../model/types';
import { age, formatCpu, formatMem, podResources } from '../model/units';
import { shortName } from '../model/view';
import { errorText, HEALTH, warningText } from './common';
import { LiveState } from './LiveApps';

const caption = { fontSize: '0.75rem', lineHeight: 1.35 };
const AMBER = '#f4c030';

/**
 * Why an app needs attention ("…-worker-deployment: ImagePullBackOff · 5d"), at most `max` lines;
 * every reason on hover.
 */
export function WhyLine({
  app,
  live,
  max = 2,
}: {
  app: ApplicationJson;
  live: LiveState;
  max?: number;
}) {
  const health = healthOf(app);
  const color = health === 'Degraded' || health === 'Missing' ? errorText : warningText;
  let text: string[] = [];
  if (live.state === 'ready') {
    // The reason first: when the line is cut, what is lost is the end of a resource name.
    text = appIssues(app, live.tree, live.objects).map(p => {
      const who = shortName((p.owner || p.node).name, [app.metadata.name], 32);
      return `${p.reason}${p.since ? ` · ${age(p.since)}` : ''} · ${who}`;
    });
  } else if (health !== 'Healthy' && app.status?.health?.message) {
    const cause = causedBy(app.status.health.message);
    text = [
      cause
        ? `${cause.kind} ${shortName(
            cause.name,
            [app.metadata.name],
            32
          )} is ${health.toLowerCase()}`
        : app.status.health.message,
    ];
  }
  if (!text.length) return null;
  const more = text.length - max;
  return (
    <Tooltip title={<Box sx={{ whiteSpace: 'pre-line' }}>{text.join('\n')}</Box>}>
      <Box sx={{ minWidth: 0 }}>
        {text.slice(0, max).map((t, i) => (
          <Box key={i} sx={{ display: 'flex', alignItems: 'center', gap: 0.5, minWidth: 0 }}>
            <Typography sx={{ ...caption, color, flex: 1, minWidth: 0 }} noWrap>
              {t}
            </Typography>
            {i === max - 1 && more > 0 && (
              <Typography sx={{ ...caption, color: 'text.secondary', flexShrink: 0 }}>
                +{more}
              </Typography>
            )}
          </Box>
        ))}
      </Box>
    </Tooltip>
  );
}

interface PodStats {
  total: number;
  ready: number;
  restarts: number;
  looping: boolean;
  usage?: { cpu: number; mem: number; reqCpu: number; reqMem: number };
}

function podStats(live: LiveState): PodStats | null {
  if (live.state !== 'ready') return null;
  const s = podSummary(live.tree);
  const running = s.pods.filter(p => p.status?.phase === 'Running');
  const req = podResources(running);
  let usage: PodStats['usage'];
  if (live.usage) {
    let cpu = 0;
    let mem = 0;
    for (const p of running) {
      const u = live.usage[`${p.metadata.namespace}/${p.metadata.name}`];
      cpu += u?.cpu || 0;
      mem += u?.mem || 0;
    }
    usage = { cpu, mem, reqCpu: req.cpu, reqMem: req.mem };
  }
  return { total: s.total, ready: s.ready, restarts: s.restarts, looping: s.looping, usage };
}

function usageText(u: NonNullable<PodStats['usage']>): string {
  return (
    `CPU ${formatCpu(u.cpu)}${u.reqCpu ? ` / ${formatCpu(u.reqCpu)}` : ''} · ` +
    `Mem ${formatMem(u.mem)}${u.reqMem ? ` / ${formatMem(u.reqMem)}` : ''}`
  );
}

/**
 * Ready pods as a bar and a count ("3/4"), with restarts; CPU and memory against requests on
 * hover. Nothing when live status is off.
 */
export function PodReadiness({ live, barWidth = 64 }: { live: LiveState; barWidth?: number }) {
  if (live.state === 'off') return null;
  if (live.state === 'loading')
    return <Typography sx={{ ...caption, color: 'text.secondary' }}>…</Typography>;
  if (live.state === 'unknown')
    return (
      <Tooltip title="Deploys to a cluster that is not in Headlamp">
        <Typography sx={{ ...caption, color: 'text.secondary' }}>Pods not visible</Typography>
      </Tooltip>
    );
  const s = podStats(live)!;
  if (!s.total)
    return <Typography sx={{ ...caption, color: 'text.secondary' }}>No pods</Typography>;
  const notReady = s.total - s.ready;
  const bad = s.looping || s.ready === 0 ? HEALTH.Degraded.color : AMBER;
  const tip = [
    `${s.ready} of ${s.total} pods ready`,
    s.restarts
      ? `${s.restarts} container restarts${s.looping ? ', one in the last 10 minutes' : ''}`
      : '',
    s.usage ? usageText(s.usage) : '',
  ].filter(Boolean);
  return (
    <Tooltip title={<Box sx={{ whiteSpace: 'pre-line' }}>{tip.join('\n')}</Box>}>
      <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, whiteSpace: 'nowrap' }}>
        <Box
          role="img"
          aria-label={`${s.ready} of ${s.total} pods ready`}
          sx={{
            width: barWidth,
            height: 6,
            borderRadius: 3,
            overflow: 'hidden',
            display: 'flex',
            flexShrink: 0,
            bgcolor: 'action.hover',
          }}
        >
          <Box sx={{ flex: s.ready, bgcolor: HEALTH.Healthy.color }} />
          {notReady > 0 && <Box sx={{ flex: notReady, bgcolor: bad }} />}
        </Box>
        <Typography sx={{ ...caption, fontWeight: 600, color: notReady ? bad : 'text.primary' }}>
          {s.ready}/{s.total}
          <Box component="span" sx={{ fontWeight: 400, color: 'text.secondary' }}>
            {' '}
            ready
          </Box>
        </Typography>
        {s.restarts > 0 && (
          <Box
            sx={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: 0.25,
              ...caption,
              color: s.looping ? errorText : 'text.secondary',
            }}
          >
            <Icon icon="mdi:restart" width={14} />
            {s.restarts}
          </Box>
        )}
      </Box>
    </Tooltip>
  );
}

/** Where the app deploys: cluster, then namespace. */
export function DestinationCell({ app, inline }: { app: ApplicationJson; inline?: boolean }) {
  const d = app.spec?.destination;
  const cluster = d?.name || (d?.server === IN_CLUSTER ? 'in-cluster' : d?.server) || '-';
  const title = `${d?.server || d?.name || ''}${d?.namespace ? ` / ${d.namespace}` : ''}`;
  if (inline) {
    return (
      <Typography variant="body2" noWrap title={title} sx={{ minWidth: 0 }}>
        {cluster}
        <Box component="span" sx={{ color: 'text.secondary' }}>
          {' / '}
          {d?.namespace || '-'}
        </Box>
      </Typography>
    );
  }
  // Cluster names differ at their end: wrap them rather than cut them.
  return (
    <Box sx={{ minWidth: 0, overflowWrap: 'anywhere' }} title={title}>
      <Typography variant="body2">{cluster}</Typography>
      <Typography sx={{ ...caption, color: 'text.secondary' }}>{d?.namespace || '-'}</Typography>
    </Box>
  );
}

/** "repo › path" and its branch, one line each, with "+1" for more sources; all on hover. */
export function SourceCell({ app }: { app: ApplicationJson }) {
  const sources = sourcesOf(app.spec);
  if (!sources.length) return <>-</>;
  const [first] = sources;
  return (
    <Tooltip
      title={
        <Box sx={{ whiteSpace: 'pre-line' }}>
          {sources.map(s => `${s.repoURL || ''}\n${sourceLabel(s)}`).join('\n\n')}
        </Box>
      }
    >
      <Box sx={{ minWidth: 0 }}>
        <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.75, minWidth: 0 }}>
          <Typography variant="body2" noWrap sx={{ minWidth: 0 }}>
            {sourceShort(first)}
          </Typography>
          {sources.length > 1 && (
            <Typography sx={{ ...caption, color: 'text.secondary', flexShrink: 0 }}>
              +{sources.length - 1}
            </Typography>
          )}
        </Box>
        {!first.chart && first.targetRevision && (
          <Typography sx={{ ...caption, color: 'text.secondary' }} noWrap>
            @ {first.targetRevision}
          </Typography>
        )}
      </Box>
    </Tooltip>
  );
}

const CHANGE_LABEL = { sync: '', deploy: 'deployed', reconcile: 'compared' };

/**
 * Last sync, else last deployment, else last comparison with Git. Compact: the kind of change is
 * left to the tooltip.
 */
export function LastChangeCell({ app, compact }: { app: ApplicationJson; compact?: boolean }) {
  const c = lastChange(app);
  if (!c) return <>-</>;
  return (
    <Tooltip
      title={
        c.kind === 'sync'
          ? 'Last sync operation'
          : c.kind === 'deploy'
          ? 'Argo CD recorded no sync operation; last deployment in its history'
          : 'Argo CD recorded no sync; last time it compared the app with Git'
      }
    >
      <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.5, whiteSpace: 'nowrap' }}>
        {c.kind === 'reconcile' && <Icon icon="mdi:compare-horizontal" width={14} />}
        <DateLabel date={c.at} format="mini" />
        {!compact && CHANGE_LABEL[c.kind] && (
          <Typography sx={{ ...caption, color: 'text.secondary' }}>
            {CHANGE_LABEL[c.kind]}
          </Typography>
        )}
      </Box>
    </Tooltip>
  );
}

function Fact({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <>
      <Typography sx={{ ...caption, color: 'text.secondary', pt: '1px' }}>{label}</Typography>
      <Box sx={{ minWidth: 0, ...caption }}>{children}</Box>
    </>
  );
}

const small = { height: 20, fontSize: '0.7rem', maxWidth: '100%' };

/**
 * What the list keeps out of the way: every source with its branch, images, synced commits,
 * CPU and memory, sync policy, project and labels.
 */
export function AppFacts({
  app,
  live,
  columns = 1,
}: {
  app: ApplicationJson;
  live: LiveState;
  /** Side-by-side groups of facts (the table's expanded row uses two). */
  columns?: 1 | 2;
}) {
  const sources = sourcesOf(app.spec);
  const images = app.status?.summary?.images || [];
  const revisions = app.status?.sync?.revisions?.length
    ? app.status.sync.revisions
    : app.status?.sync?.revision
    ? [app.status.sync.revision]
    : [];
  const labels = Object.entries(app.metadata.labels || {});
  const stats = podStats(live);
  const auto = app.spec?.syncPolicy?.automated;
  const policy = isAutoSync(app)
    ? ['Auto-sync', auto?.prune ? 'prune' : '', auto?.selfHeal ? 'self-heal' : '']
        .filter(Boolean)
        .join(', ')
    : 'Manual sync';
  const grid = {
    display: 'grid',
    gridTemplateColumns: '72px minmax(0, 1fr)',
    gap: '6px 12px',
    alignContent: 'start',
  };
  const where = (
    <Box sx={grid}>
      <Fact label={sources.length > 1 ? 'Sources' : 'Source'}>
        {sources.map((s, i) => (
          <Box key={i} sx={{ wordBreak: 'break-word', mb: i < sources.length - 1 ? 0.5 : 0 }}>
            <Box component="span" title={s.repoURL}>
              {/* Narrow card: the repository's name, its full URL on hover. */}
              {columns === 2 ? shortRepo(s.repoURL) : repoName(s.repoURL)}
            </Box>
            <Box component="span" sx={{ color: 'text.secondary' }}>
              {' '}
              {s.chart
                ? `› ${s.chart} ${s.targetRevision || ''}`
                : s.ref && !s.path
                ? `(ref: ${s.ref})`
                : `› ${s.path || '.'} @ ${s.targetRevision || 'HEAD'}`}
            </Box>
          </Box>
        ))}
      </Fact>
      {revisions.length > 0 && (
        <Fact label="Synced to">
          <Box sx={{ fontFamily: 'monospace' }}>
            {revisions.map((r, i) => {
              const url = commitURL(sources[i]?.repoURL, r);
              return (
                <React.Fragment key={i}>
                  {i > 0 && ', '}
                  {url ? (
                    <MuiLink href={url} target="_blank" rel="noopener noreferrer" title={r}>
                      {shortRevision(r)}
                    </MuiLink>
                  ) : (
                    <span title={r}>{shortRevision(r)}</span>
                  )}
                </React.Fragment>
              );
            })}
          </Box>
        </Fact>
      )}
      <Fact label="Sync policy">{policy}</Fact>
      <Fact label="Project">{app.spec?.project || 'default'}</Fact>
    </Box>
  );
  const what = (
    <Box sx={grid}>
      {images.length > 0 && (
        <Fact label="Images">
          <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 0.5 }}>
            {images.map(i => (
              <Tooltip key={i} title={i}>
                <Chip size="small" variant="outlined" label={imageShort(i)} sx={small} />
              </Tooltip>
            ))}
          </Box>
        </Fact>
      )}
      {stats?.usage && <Fact label="Usage">{usageText(stats.usage)}</Fact>}
      {labels.length > 0 && (
        <Fact label="Labels">
          <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 0.5 }}>
            {labels.map(([k, v]) => (
              <Chip key={k} size="small" variant="outlined" label={`${k}=${v}`} sx={small} />
            ))}
          </Box>
        </Fact>
      )}
    </Box>
  );
  return (
    <Box
      sx={{
        display: 'grid',
        gap: 1,
        gridTemplateColumns: columns === 2 ? { xs: '1fr', md: '1fr 1fr' } : '1fr',
        alignItems: 'start',
        columnGap: 4,
      }}
    >
      {where}
      {what}
    </Box>
  );
}

/** Star that keeps an app among the favourites of this browser. */
export function FavoriteButton({ on, onToggle }: { on: boolean; onToggle: () => void }) {
  return (
    <Tooltip title={on ? 'Remove from favourites' : 'Add to favourites'}>
      <IconButton
        size="small"
        aria-label={on ? 'Remove from favourites' : 'Add to favourites'}
        aria-pressed={on}
        onClick={e => {
          e.stopPropagation();
          onToggle();
        }}
        onMouseDown={e => e.stopPropagation()}
        sx={{ color: on ? '#f4c030' : 'text.disabled' }}
      >
        <Icon icon={on ? 'mdi:star' : 'mdi:star-outline'} width={20} />
      </IconButton>
    </Tooltip>
  );
}
